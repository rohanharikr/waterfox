/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Door link parsing and signature verification (2026-11-30).
 *
 * This is a Gecko/WebCrypto port of three pure-logic files from the KeeWeb
 * repo (keepass-osmio), where this was designed and verified against
 * Kevin's Nov 24 door-link format: app/scripts/comp/app/door-link.js
 * (link grammar + verification + IDQA decision), der.js (minimal DER
 * reader, the subset parseCertificate needs), and x509-lite.js
 * (parseCertificate only - its verifyWithSpki/isSignedBy use Node's
 * crypto.createPublicKey/crypto.verify, which don't exist here).
 *
 * Porting notes:
 *  - atob/btoa are available as globals in a .sys.mjs module (confirmed
 *    against existing use in toolkit/modules/E10SUtils.sys.mjs and
 *    browser/components/backup/ArchiveUtils.sys.mjs), so the base64url
 *    helpers port unchanged.
 *  - No Buffer here; everything is Uint8Array/ArrayBuffer, which
 *    crypto.subtle accepts directly.
 *  - Node's crypto.verify() is synchronous; crypto.subtle.verify() is a
 *    Promise. That makes verifyDoorSignature and evaluateDoorLink async
 *    here, where the originals were sync - fine, since every caller on
 *    this side (DoorWorksLobbies.sys.mjs, the Places API) is already
 *    async.
 *  - Node's "ieee-p1363" dsaEncoding (raw r||s, no DER wrapping) for
 *    ECDSA is WebCrypto's native signature format for the ECDSA
 *    algorithm - crypto.subtle.verify needs no extra encoding step for
 *    the ECDSA cases, unlike the original's `dsaEncoding: 'ieee-p1363'`
 *    option that exists only because Node defaults to DER there.
 *  - parseDoorLink() itself needed no logic changes at all - it's pure
 *    string/URL parsing, no crypto - only copied over as-is.
 *
 * Still not reproduced here: isSignedBy() (verifying a cert against an
 * issuer, for chain building) and the OCSP/AIA extension readers -
 * evaluateDoorLink() only needs leaf-certificate parsing, fingerprint
 * matching and the one signature check, not a full chain validator.
 * ocspDer is threaded through unparsed, same as the original, for a
 * caller to check separately.
 *
 * pqsigvalue/pqkey (2026-12-05): this was the real follow-up the original
 * port flagged above and in docs/certificate-vault-auth.md §21 - a hybrid-
 * signed door link (classical + ML-DSA-65, keeweb's door-link.js and
 * scripts/sign-door-link.js --pq-key) was being flatly rejected here, since
 * TrailingParams didn't recognize pqsigvalue/pqkey at all (anything after
 * sigvalue that isn't in TrailingParams fails as "unexpected parameter
 * after the signature"). Ported the same hybrid policy keeweb's door-link.js
 * uses: both absent, or both present and both must verify - never either/or,
 * and never optional once present. The ML-DSA-65 primitive itself has no
 * platform API here (checked directly: NSS already has real ML-DSA support
 * at the C/PKCS#11 layer - security/nss/lib/util/ml_dsat.h - but it isn't
 * exposed to privileged JS anywhere in this tree, and WebCrypto's
 * crypto.subtle doesn't recognize an "ML-DSA" algorithm name), so this uses
 * the same pure-JS @noble/post-quantum implementation keeweb's pq-sign.js
 * already relies on for the identical reason, vendored under
 * thirdparty/noble-post-quantum/ (see the README there for exactly what was
 * changed from upstream, and - importantly - what about this port could NOT
 * be verified from a sandbox with no way to build or run this browser).
 */

import { ml_dsa65 } from "./thirdparty/noble-post-quantum/ml-dsa.sys.mjs";

const IdqaCount = 8;
const Schemes = ["doorworks:", "https:"];
const SigvalueMarker = "&sigvalue=";
const Base64UrlRe = /^[A-Za-z0-9_-]+$/;
const TokenRe = /^[A-Za-z0-9._:-]{1,64}$/;
const SignedParams = ["sigpolicyid", "sigalg", "digestalg", "nonce", "idqa"];
const TrailingParams = ["sigvalue", "cert", "ocsp", "pqsigvalue", "pqkey"];

// Same never-throws wrapper pq-sign.js uses on the keeweb side, for the same
// reason: a malformed signature or key must read as "doesn't verify", not
// propagate an exception up through evaluateDoorLink().
function pqVerify(publicKey, data, signature) {
  try {
    return ml_dsa65.verify(signature, data, publicKey);
  } catch (e) {
    return false;
  }
}

// sigalg + digestalg -> WebCrypto import/verify params.
const Algorithms = {
  "ECDSA-P256": {
    digests: ["SHA-256"],
    importParams: { name: "ECDSA", namedCurve: "P-256" },
    verifyParams: { name: "ECDSA", hash: "SHA-256" },
  },
  "ECDSA-P384": {
    digests: ["SHA-384"],
    importParams: { name: "ECDSA", namedCurve: "P-384" },
    verifyParams: { name: "ECDSA", hash: "SHA-384" },
  },
  "RSA-PSS": {
    digests: ["SHA-256", "SHA-384"],
    importParams: digestalg => ({ name: "RSA-PSS", hash: digestalg }),
    verifyParams: digestalg => ({
      name: "RSA-PSS",
      saltLength: digestalg === "SHA-384" ? 48 : 32,
    }),
  },
  "RSA-PKCS1": {
    digests: ["SHA-256", "SHA-384"],
    importParams: digestalg => ({ name: "RSASSA-PKCS1-v1_5", hash: digestalg }),
    verifyParams: () => ({ name: "RSASSA-PKCS1-v1_5" }),
  },
};

function fail(error) {
  return { ok: false, error };
}

function base64UrlToBytes(s) {
  if (!Base64UrlRe.test(s)) {
    throw new Error("not base64url");
  }
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

// --- minimal DER reader: just enough for an X.509 leaf certificate -------

function readTlv(buf, offset = 0) {
  if (offset + 2 > buf.length) {
    throw new Error("DER: truncated header");
  }
  const tag = buf[offset];
  if ((tag & 0x1f) === 0x1f) {
    throw new Error("DER: multi-byte tags not supported");
  }
  let len = buf[offset + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) {
      throw new Error("DER: unsupported length encoding");
    }
    if (offset + 2 + n > buf.length) {
      throw new Error("DER: truncated length");
    }
    len = 0;
    for (let i = 0; i < n; i++) {
      len = len * 256 + buf[offset + 2 + i];
    }
    hdr += n;
  }
  const end = offset + hdr + len;
  if (end > buf.length) {
    throw new Error("DER: value runs past end of input");
  }
  return { tag, start: offset, end, bytes: buf.subarray(offset, end), value: buf.subarray(offset + hdr, end) };
}

function derParse(buf) {
  const node = readTlv(buf, 0);
  if (node.end !== buf.length) {
    throw new Error("DER: trailing data");
  }
  return node;
}

function derChildren(node) {
  const out = [];
  let off = 0;
  while (off < node.value.length) {
    const child = readTlv(node.value, off);
    out.push(child);
    off = child.end;
  }
  return out;
}

function derUnwrapExplicit(node) {
  const kids = derChildren(node);
  if (kids.length !== 1) {
    throw new Error("DER: explicit tag should wrap exactly one element");
  }
  return kids[0];
}

function derExpectTag(node, tag, what) {
  if (node.tag !== tag) {
    throw new Error(`DER: expected ${what || "tag"} 0x${tag.toString(16)}, got 0x${node.tag.toString(16)}`);
  }
  return node;
}

const DerTag = { BIT_STRING: 0x03, UTC_TIME: 0x17, GENERALIZED_TIME: 0x18, SEQUENCE: 0x30, ctx: n => 0xa0 | n };

function derReadBitString(node) {
  derExpectTag(node, DerTag.BIT_STRING, "BIT STRING");
  if (node.value[0] !== 0) {
    throw new Error("DER: BIT STRING with unused bits not supported");
  }
  return node.value.subarray(1);
}

function derReadTime(node) {
  const s = new TextDecoder().decode(node.value);
  let m;
  if (node.tag === DerTag.GENERALIZED_TIME) {
    m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(s);
  } else if (node.tag === DerTag.UTC_TIME) {
    m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})()Z$/.exec(s);
    if (m) {
      const yy = Number(m[1]);
      m[1] = String(yy < 50 ? 2000 + yy : 1900 + yy);
    }
  }
  if (!m) {
    throw new Error(`DER: unsupported time "${s}"`);
  }
  const ms = m[7] ? Math.round(Number(m[7]) * 1000) : 0;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms));
}

/** Accepts DER bytes or a PEM string. */
function toDer(certOrPem) {
  if (typeof certOrPem !== "string") {
    return certOrPem instanceof Uint8Array ? certOrPem : new Uint8Array(certOrPem);
  }
  const b64 = certOrPem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

/** Leaf-certificate fields evaluateDoorLink needs: spkiDer, notBefore/notAfter, der. */
function parseCertificate(certOrPem) {
  const der = toDer(certOrPem);
  const root = derExpectTag(derParse(der), DerTag.SEQUENCE, "Certificate");
  const [tbsNode] = derChildren(root);
  const tbs = derChildren(tbsNode);
  let i = 0;
  if (tbs[0].tag === DerTag.ctx(0)) {
    i++; // version
  }
  i++; // serial
  i++; // signature algorithm (repeated in outer)
  i++; // issuer
  const validity = derChildren(tbs[i++]);
  i++; // subject
  const spkiNode = tbs[i++];
  return {
    der,
    spkiDer: spkiNode.bytes,
    notBefore: derReadTime(validity[0]),
    notAfter: derReadTime(validity[1]),
  };
}

// --- door-link grammar (unchanged from the KeeWeb original - pure parsing) --

/**
 * Reads a door link. Returns
 *   { ok, scheme, host, path, idqa: number[8], signed: bool, signature?, ignored: string[] }
 * signature = { signingInput, sigpolicyid, sigalg, digestalg, nonce, sigvalue, cert, ocsp }
 */
function parseDoorLink(link, { allowedHttpsHosts = [] } = {}) {
  if (typeof link !== "string" || link.length > 16384) {
    return fail("Door link is missing or too long");
  }
  if (!/^[\x21-\x7e]+$/.test(link)) {
    return fail("Door link must be plain ASCII with no spaces");
  }
  let url;
  try {
    url = new URL(link);
  } catch (e) {
    return fail("Door link is not a valid URL");
  }
  if (!Schemes.includes(url.protocol)) {
    return fail(`Door links must use ${Schemes.join(" or ")}`);
  }
  if (url.protocol === "https:" && !allowedHttpsHosts.includes(url.hostname)) {
    return fail(`Door links over https must be on ${allowedHttpsHosts.join(", ") || "our domain"}`);
  }
  if (url.username || url.password) {
    return fail("Door link must not carry a user name or password");
  }
  if (link.includes("#")) {
    return fail("Door link must not contain #");
  }

  const qIx = link.indexOf("?");
  const query = qIx >= 0 ? link.slice(qIx + 1) : "";
  const values = {};
  const order = [];
  const ignored = [];
  for (const pair of query ? query.split("&") : []) {
    const eq = pair.indexOf("=");
    const name = eq >= 0 ? pair.slice(0, eq) : pair;
    const value = eq >= 0 ? pair.slice(eq + 1) : "";
    if (!SignedParams.includes(name) && !TrailingParams.includes(name)) {
      if (order.includes("sigvalue")) {
        return fail(`Unexpected parameter after the signature: ${name}`);
      }
      ignored.push(name);
      continue;
    }
    if (name in values) {
      return fail(`Door link repeats ${name}`);
    }
    if (value.includes("%")) {
      return fail(`Door link must not percent-encode ${name}`);
    }
    values[name] = value;
    order.push(name);
  }

  let idqa = new Array(IdqaCount).fill(0);
  if ("idqa" in values) {
    if (!/^\d{8}$/.test(values.idqa)) {
      return fail("idqa must be exactly 8 digits");
    }
    idqa = values.idqa.split("").map(Number);
  }

  const base = {
    ok: true,
    scheme: url.protocol.slice(0, -1),
    host: url.hostname,
    path: url.pathname,
    idqa,
    ignored,
  };
  const hasSigParts = TrailingParams.some(p => p in values);
  if (!hasSigParts) {
    return { ...base, signed: false };
  }

  // sigvalue, cert, [ocsp], [pqsigvalue, pqkey] must be the last parameters,
  // in that order. The pq pair is optional but comes as a pair, same rule
  // keeweb's door-link.js parseDoorLink() uses.
  const hasPq = "pqsigvalue" in values || "pqkey" in values;
  if (hasPq && !("pqsigvalue" in values && "pqkey" in values)) {
    return fail("pqsigvalue and pqkey must both be present, or neither");
  }
  const expectedTail = ["sigvalue", "cert"];
  if ("ocsp" in values) {
    expectedTail.push("ocsp");
  }
  if (hasPq) {
    expectedTail.push("pqsigvalue", "pqkey");
  }
  const tail = order.slice(order.indexOf("sigvalue"));
  if (!("sigvalue" in values) || tail.join() !== expectedTail.join()) {
    return fail(
      "Signature parameters must end the link as sigvalue, cert[, ocsp][, pqsigvalue, pqkey]"
    );
  }
  if (link.split(SigvalueMarker).length !== 2) {
    return fail("Door link must contain exactly one &sigvalue=");
  }
  for (const p of ["sigpolicyid", "sigalg", "digestalg", "nonce"]) {
    if (!(p in values) || !TokenRe.test(values[p])) {
      return fail(`Signed door link needs a valid ${p}`);
    }
  }
  for (const p of expectedTail) {
    if (!Base64UrlRe.test(values[p])) {
      return fail(`${p} must be base64url`);
    }
  }
  return {
    ...base,
    signed: true,
    signature: {
      signingInput: link.slice(0, link.indexOf(SigvalueMarker)),
      sigpolicyid: values.sigpolicyid,
      sigalg: values.sigalg,
      digestalg: values.digestalg,
      nonce: values.nonce,
      sigvalue: values.sigvalue,
      cert: values.cert,
      ocsp: values.ocsp || null,
      pqsigvalue: values.pqsigvalue || null,
      pqkey: values.pqkey || null,
    },
  };
}

/**
 * Checks a parsed link's signature with WebCrypto.
 *   resolveCertificate(fingerprint) -> certificate (DER/PEM) the caller
 *   already trusts, or null (may be async). fingerprint = base64url
 *   SHA-256 of the DER.
 *   resolvePqKey(fingerprint) -> raw ML-DSA-65 public key bytes the caller
 *   already trusts, or null (may be async). fingerprint = base64url SHA-256
 *   of the raw key. Only consulted when the link carries pqsigvalue/pqkey;
 *   a link with no PQ signature verifies exactly as before.
 * Returns { ok, certificate, ocspDer, pqKeyFingerprint } or
 * { ok: false, error }. pqKeyFingerprint is null when the link had no PQ
 * signature, so callers can tell "verified classical-only" from "verified
 * hybrid" if that distinction ever matters to them - same as keeweb's
 * door-link.js.
 */
async function verifyDoorSignature(
  signature,
  { resolveCertificate, resolvePqKey, now = new Date(), allowedPolicies }
) {
  const alg = Algorithms[signature.sigalg];
  if (!alg) {
    return fail("Unsupported signature algorithm");
  }
  if (!alg.digests.includes(signature.digestalg)) {
    return fail("Unsupported digest for this signature algorithm");
  }
  if (allowedPolicies && !allowedPolicies.includes(signature.sigpolicyid)) {
    return fail("Unknown signature policy");
  }
  const certInput = await resolveCertificate(signature.cert);
  if (!certInput) {
    return fail("Door link is signed by an unknown certificate");
  }
  let cert;
  try {
    cert = parseCertificate(certInput);
  } catch (e) {
    return fail("Signing certificate could not be read");
  }
  if (bytesToBase64Url(await sha256(cert.der)) !== signature.cert) {
    return fail("Signing certificate does not match its fingerprint");
  }
  if (now < cert.notBefore || now > cert.notAfter) {
    return fail("Signing certificate is not valid at this time");
  }

  const importParams =
    typeof alg.importParams === "function" ? alg.importParams(signature.digestalg) : alg.importParams;
  const verifyParams =
    typeof alg.verifyParams === "function" ? alg.verifyParams(signature.digestalg) : alg.verifyParams;

  let key;
  try {
    key = await crypto.subtle.importKey("spki", cert.spkiDer, importParams, false, ["verify"]);
  } catch (e) {
    return fail("Signature algorithm does not match the certificate key");
  }

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      verifyParams,
      key,
      base64UrlToBytes(signature.sigvalue),
      new TextEncoder().encode(signature.signingInput)
    );
  } catch (e) {
    valid = false;
  }
  if (!valid) {
    return fail("Door link signature is invalid");
  }
  let ocspDer = null;
  if (signature.ocsp) {
    try {
      ocspDer = base64UrlToBytes(signature.ocsp);
    } catch (e) {
      return fail("ocsp is not valid base64url");
    }
  }

  let pqKeyFingerprint = null;
  if (signature.pqsigvalue) {
    const pqPublicKey = await (resolvePqKey || (() => null))(signature.pqkey);
    if (!pqPublicKey) {
      return fail("Door link is signed by an unknown post-quantum key");
    }
    if (bytesToBase64Url(await sha256(pqPublicKey)) !== signature.pqkey) {
      return fail("Post-quantum key does not match its fingerprint");
    }
    let pqSignatureBytes;
    try {
      pqSignatureBytes = base64UrlToBytes(signature.pqsigvalue);
    } catch (e) {
      return fail("pqsigvalue is not valid base64url");
    }
    if (!pqVerify(pqPublicKey, new TextEncoder().encode(signature.signingInput), pqSignatureBytes)) {
      return fail("Door link post-quantum signature is invalid");
    }
    pqKeyFingerprint = signature.pqkey;
  }

  return { ok: true, certificate: cert, ocspDer, pqKeyFingerprint };
}

/**
 * "Credentials Issued?" (v06 spec) - checked before IDQA, same relative
 * order the spec's own flowchart puts it in: whether this device even
 * carries an mTLS-presentable credential for this Door is a separate,
 * earlier question than how good that credential's IDQA score is.
 *
 * Genuinely unlike the IDQA/signature checks above: there is still no
 * real mechanism behind either side of this (2026-12-10). Two blockers,
 * not one:
 *  (1) no signal exists anywhere in the door-link grammar (or any Kevin
 *      email) for "this Door requires mTLS" - required is caller-supplied
 *      here, same honest placeholder shape as devPersonIdqa() in
 *      browser-doorworks-lobbies.js (a dev pref, not a decided protocol).
 *  (2) there is no straightforward privileged-JS API this file found for
 *      "was a client certificate actually presented and accepted for the
 *      TLS connection that loaded this page" - that lives deep in
 *      nsITransportSecurityInfo/the socket transport, and actually
 *      *requiring* one browser-side means overriding the registered
 *      nsIClientAuthDialogService component (security/manager/ssl/
 *      ClientAuthDialogService.sys.mjs) - real platform surgery, not
 *      something to attempt blind from a sandbox with no way to build or
 *      run this browser. clientCertPresented is caller-supplied here for
 *      the same reason personIdqa is: a placeholder for a real signal
 *      nobody has built yet, not a working implementation of one.
 *
 * Returns { ok: true } or { ok: false, action: 'credentials-required' }.
 * Never throws - a bad/missing `required` is treated as "not required",
 * same fail-open-on-not-configured posture devAllowedHttpsHosts already
 * uses (a Door simply isn't held to a requirement nothing asked for).
 */
function decideMtlsAccess({ required, clientCertPresented }) {
  if (!required) {
    return { ok: true };
  }
  return clientCertPresented ? { ok: true } : { ok: false, action: "credentials-required" };
}

/**
 * Compares the door's IDQA minimums with the person's scores.
 *   person: number[8], or null when there's no ID Pair on this device yet.
 * Returns { action: 'lobby' | 'enroll' | 'upgrade', shortfalls: [{ idqa, required, have }] }
 */
function decideAccess(required, person) {
  if (!person) {
    return { action: "enroll", shortfalls: [] };
  }
  const shortfalls = [];
  for (let i = 0; i < IdqaCount; i++) {
    const have = Number(person[i]) || 0;
    if (have < required[i]) {
      shortfalls.push({ idqa: i + 1, required: required[i], have });
    }
  }
  return { action: shortfalls.length ? "upgrade" : "lobby", shortfalls };
}

/**
 * The whole check. requireSigned: refuse unsigned links.
 * A link that carries a bad signature is never treated as unsigned.
 */
async function evaluateDoorLink(link, options = {}) {
  const parsed = parseDoorLink(link, options);
  if (!parsed.ok) {
    return parsed;
  }
  let ocspDer = null;
  let certificate = null;
  let pqVerified = false;
  if (parsed.signed) {
    const check = await verifyDoorSignature(parsed.signature, {
      resolveCertificate: options.resolveCertificate || (() => null),
      resolvePqKey: options.resolvePqKey || (() => null),
      now: options.now,
      allowedPolicies: options.allowedPolicies,
    });
    if (!check.ok) {
      return check;
    }
    ocspDer = check.ocspDer;
    certificate = check.certificate;
    pqVerified = Boolean(check.pqKeyFingerprint);
  } else if (options.requireSigned) {
    return fail("This door link is not signed");
  }

  const mtls = decideMtlsAccess({
    required: options.mtlsRequired,
    clientCertPresented: options.clientCertPresented,
  });
  const base = {
    signed: parsed.signed,
    signer: certificate,
    ocspDer,
    pqVerified,
    nonce: parsed.signed ? parsed.signature.nonce : null,
    sigpolicyid: parsed.signed ? parsed.signature.sigpolicyid : null,
    door: { scheme: parsed.scheme, host: parsed.host, path: parsed.path },
    idqa: parsed.idqa,
    ignored: parsed.ignored,
  };
  if (!mtls.ok) {
    // Checked before IDQA, same order as the spec's own flowchart (see
    // decideMtlsAccess's header) - shortfalls is empty here, not omitted,
    // so callers can treat every action the same shape without a branch
    // for "does this one have shortfalls".
    return { ok: true, action: mtls.action, shortfalls: [], ...base };
  }

  const decision = decideAccess(parsed.idqa, options.personIdqa || null);
  return { ok: true, action: decision.action, shortfalls: decision.shortfalls, ...base };
}

export const DoorWorksDoorLink = {
  IdqaCount,
  SigvalueMarker,
  Algorithms,
  parseDoorLink,
  verifyDoorSignature,
  decideAccess,
  decideMtlsAccess,
  evaluateDoorLink,
  bytesToBase64Url,
  base64UrlToBytes,
};
