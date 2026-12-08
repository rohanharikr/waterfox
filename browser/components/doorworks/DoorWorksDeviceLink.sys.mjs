/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Second-device enrollment (2026-11-30): a Gecko/WebCrypto port of
 * KeeWeb's app/scripts/comp/app/device-link.js (the agreed flow from
 * Kevin's Nov 24 email: new device makes a key pair and shows a QR code;
 * the first device's Foundational ID Pair approves it; the new device
 * sends its own CSR to the CA, carrying the approved request id).
 *
 * Same porting approach as DoorWorksDoorLink.sys.mjs (see that file's
 * header for the general notes on atob/btoa, no Buffer, async
 * crypto.subtle replacing sync Node crypto.verify/sign). Reuses its
 * Algorithms table and base64url helpers rather than duplicating them.
 *
 * Two differences from the original worth calling out:
 *  - createApproval() took a Node KeyObject there; here it takes a
 *    CryptoKey (whatever imported the Foundational private key - out of
 *    scope for this module, same as the original left key import to its
 *    caller).
 *  - parseCsr()/matchCsrToApproval() are CA-side (Martin's side, not
 *    this browser's), included anyway because they're pure logic with
 *    no Node dependency once ported, and keeping the whole flow in one
 *    place is easier to review against the original than splitting it.
 *    Not invoked from anywhere in this browser yet.
 *
 * No UI wiring yet (no QR display, no camera-based scanning, no "Add a
 * device" menu entry) - this is the logic layer only, same scoping as
 * DoorWorksDoorLink.sys.mjs's first commit.
 */

import { DoorWorksDoorLink } from "moz-src:///browser/components/doorworks/DoorWorksDoorLink.sys.mjs";

const { Algorithms, bytesToBase64Url, base64UrlToBytes } = DoorWorksDoorLink;

const LinkScheme = "doorworks-link:";
const ApproveScheme = "doorworks-approve:";
const SigvalueMarker = "&sigvalue=";
const MaxLifetimeSec = 15 * 60;
const DefaultLifetimeSec = 10 * 60;
const OidChallengePassword = "1.2.840.113549.1.9.7";
const NameRe = /^[A-Za-z0-9._-]{1,32}$/;
const B64u = /^[A-Za-z0-9_-]+$/;

// Signature-algorithm OID -> WebCrypto params, for matchCsrToApproval's
// proof-of-possession check. A small subset of der.js's signatureAlg():
// just the OIDs a CSR's own self-signature can use. componentLen is set
// only for the ECDSA cases - see derEcdsaSigToRaw below for why.
const SigAlgOidToWebCrypto = {
  "1.2.840.113549.1.1.11": { importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verifyParams: { name: "RSASSA-PKCS1-v1_5" } }, // sha256WithRSA
  "1.2.840.113549.1.1.12": { importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" }, verifyParams: { name: "RSASSA-PKCS1-v1_5" } }, // sha384WithRSA
  "1.2.840.10045.4.3.2": { importParams: { name: "ECDSA", namedCurve: "P-256" }, verifyParams: { name: "ECDSA", hash: "SHA-256" }, componentLen: 32 }, // ecdsaSha256
  "1.2.840.10045.4.3.3": { importParams: { name: "ECDSA", namedCurve: "P-384" }, verifyParams: { name: "ECDSA", hash: "SHA-384" }, componentLen: 48 }, // ecdsaSha384
};

// A CSR's own self-signature (unlike the door-link/approval signatures
// elsewhere in this file, which this code produces itself in WebCrypto's
// native raw r||s form) is encoded the way X.509/PKCS#10 always encode
// ECDSA: DER SEQUENCE of two INTEGERs (r, s) - confirmed against a real
// `openssl req` CSR, which fails WebCrypto's verify unconverted.
// WebCrypto's ECDSA verify wants raw, fixed-width r||s instead, so this
// is the one place in the port that needs an encoding conversion the
// original (Node's crypto.verify, which accepts DER directly) didn't.
function derEcdsaSigToRaw(der, componentLen) {
  const root = readTlv(der, 0);
  derExpectTag(root, DerTag.SEQUENCE, "ECDSA-Sig-Value");
  const [rNode, sNode] = derChildren(root);
  const toFixedWidth = intNode => {
    let v = intNode.value;
    while (v.length > 1 && v[0] === 0) {
      v = v.subarray(1);
    }
    if (v.length > componentLen) {
      throw new Error("DER: integer too large for component width");
    }
    const out = new Uint8Array(componentLen);
    out.set(v, componentLen - v.length);
    return out;
  };
  const r = toFixedWidth(rNode);
  const s = toFixedWidth(sNode);
  const raw = new Uint8Array(componentLen * 2);
  raw.set(r, 0);
  raw.set(s, componentLen);
  return raw;
}

function fail(error) {
  return { ok: false, error };
}

function readQuery(text, scheme) {
  if (typeof text !== "string" || text.length > 4096 || !/^[\x21-\x7e]+$/.test(text)) {
    return null;
  }
  if (!text.startsWith(scheme + "?")) {
    return null;
  }
  const values = {};
  const order = [];
  for (const pair of text.slice(scheme.length + 1).split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) {
      return null;
    }
    const name = pair.slice(0, eq);
    if (name in values || pair.includes("%")) {
      return null;
    }
    values[name] = pair.slice(eq + 1);
    order.push(name);
  }
  return { values, order };
}

async function keyHash(spkiDer) {
  const digest = await crypto.subtle.digest("SHA-256", spkiDer);
  return bytesToBase64Url(new Uint8Array(digest));
}

/** 6 digits both screens show, so the person can see they match. */
function confirmCode(kh) {
  const b = base64UrlToBytes(kh);
  const n = ((b[0] << 16) | (b[1] << 8) | b[2]) % 1000000;
  return String(n).padStart(6, "0");
}

/** Step 1, new device. spkiDer: this device's new public key, SPKI DER. */
async function createLinkRequest({ spkiDer, name, now = new Date(), lifetimeSec = DefaultLifetimeSec }) {
  if (!NameRe.test(name)) {
    throw new Error("Device name: 1-32 letters, digits, . _ -");
  }
  const requestId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const kh = await keyHash(spkiDer);
  const exp = Math.floor(now.getTime() / 1000) + Math.min(lifetimeSec, MaxLifetimeSec);
  return {
    requestId,
    keyHash: kh,
    exp,
    confirmCode: confirmCode(kh),
    qr: `${LinkScheme}?v=1&req=${requestId}&kh=${kh}&exp=${exp}&name=${name}`,
  };
}

function checkLinkFields(v, now) {
  if (v.v !== "1") {
    return "Unsupported version";
  }
  if (!B64u.test(v.req || "") || v.req.length !== 22) {
    return "Bad request id";
  }
  if (!B64u.test(v.kh || "") || v.kh.length !== 43) {
    return "Bad key hash";
  }
  if (!/^\d{1,12}$/.test(v.exp || "")) {
    return "Bad expiry";
  }
  const exp = Number(v.exp);
  const nowSec = Math.floor(now.getTime() / 1000);
  if (exp <= nowSec) {
    return "This request has expired; show a new code on the new device";
  }
  if (exp - nowSec > MaxLifetimeSec) {
    return "Expiry is too far ahead";
  }
  if (!NameRe.test(v.name || "")) {
    return "Bad device name";
  }
  return null;
}

/** Step 2a, first device: read the scanned QR. Untrusted input. */
function parseLinkRequest(qr, { now = new Date() } = {}) {
  const q = readQuery(qr, LinkScheme);
  if (!q || q.order.join() !== "v,req,kh,exp,name") {
    return fail("Not a DoorWorks device-link code");
  }
  const problem = checkLinkFields(q.values, now);
  if (problem) {
    return fail(problem);
  }
  const v = q.values;
  return {
    ok: true,
    requestId: v.req,
    keyHash: v.kh,
    exp: Number(v.exp),
    name: v.name,
    confirmCode: confirmCode(v.kh),
  };
}

/**
 * Step 2b, first device, after the person approves: sign with the
 * Foundational ID Pair. `foundationalKey` is a CryptoKey (private,
 * usable for "sign") the caller already imported; `foundationalCertDer`
 * its certificate's DER bytes.
 *
 * sigalg/digestalg are derived from `foundationalKey.algorithm` itself
 * (CryptoKey.algorithm is a public, readable property per the WebCrypto
 * spec), the same way the original Node version introspected
 * `key.asymmetricKeyType`/`key.asymmetricKeyDetails.namedCurve` rather
 * than trusting a caller-supplied kind/curve - this used to take
 * `keyKind`/`curve` as separate parameters instead, which meant a caller
 * could pass a `curve` that didn't actually match the key it also passed
 * (e.g. claim "P-256" for an imported P-384 key), producing a signed
 * approval whose sigalg/digestalg fields describe the wrong algorithm.
 * That would have failed closed, not open - verifyApproval's importKey
 * call would reject the mismatch - but there's no reason to leave the
 * footgun in place for whichever caller wires this up first. No caller
 * exists yet (checked: browser-doorworks-devicelink.js's UI only reads
 * requests so far, never signs an approval), so this is safe to tighten
 * now rather than after something depends on the old shape.
 */
async function createApproval(link, { foundationalKey, foundationalCertDer }) {
  const keyAlg = foundationalKey.algorithm || {};
  let sigalg;
  let digestalg = "SHA-256";
  let verifyParams;
  if (keyAlg.name === "ECDSA") {
    const curve = keyAlg.namedCurve;
    if (!["P-256", "P-384"].includes(curve)) {
      throw new Error("Unsupported curve");
    }
    sigalg = curve === "P-384" ? "ECDSA-P384" : "ECDSA-P256";
    digestalg = curve === "P-384" ? "SHA-384" : "SHA-256";
    verifyParams = { name: "ECDSA", hash: digestalg };
  } else if (keyAlg.name === "RSA-PSS") {
    sigalg = "RSA-PSS";
    verifyParams = Algorithms["RSA-PSS"].verifyParams(digestalg);
  } else {
    throw new Error("Unsupported key type");
  }
  const approver = bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", foundationalCertDer)));
  const signed =
    `${ApproveScheme}?v=1&req=${link.requestId}&kh=${link.keyHash}&exp=${link.exp}` +
    `&name=${link.name}&approver=${approver}&sigalg=${sigalg}&digestalg=${digestalg}`;
  const sig = await crypto.subtle.sign(verifyParams, foundationalKey, new TextEncoder().encode(signed));
  return `${signed}${SigvalueMarker}${bytesToBase64Url(new Uint8Array(sig))}`;
}

/**
 * Step 4a, CA: check an approval.
 *   resolveFoundational(fingerprint) -> the person's Foundational
 *   certificate (DER bytes or SPKI-importable form) if the CA knows it,
 *   else null (may be async). Caller also supplies the already-parsed
 *   certificate's spkiDer/notBefore/notAfter/der via resolveFoundational
 *   returning that shape - see DoorWorksDoorLink.sys.mjs's parseCertificate
 *   for the same leaf-cert fields this needs.
 */
async function verifyApproval(approval, { resolveFoundational, now = new Date() }) {
  const q = readQuery(approval, ApproveScheme);
  if (!q || q.order.join() !== "v,req,kh,exp,name,approver,sigalg,digestalg,sigvalue") {
    return fail("Not a DoorWorks device approval");
  }
  if (approval.split(SigvalueMarker).length !== 2) {
    return fail("Approval must contain exactly one &sigvalue=");
  }
  const v = q.values;
  const problem = checkLinkFields(v, now);
  if (problem) {
    return fail(problem);
  }
  const alg = Algorithms[v.sigalg];
  if (!alg || !alg.digests.includes(v.digestalg)) {
    return fail("Unsupported signature algorithm");
  }
  if (!B64u.test(v.approver) || !B64u.test(v.sigvalue)) {
    return fail("Bad approver or signature encoding");
  }
  const cert = await resolveFoundational(v.approver);
  if (!cert) {
    return fail("Approver is not a known Foundational certificate");
  }
  if (bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", cert.der))) !== v.approver) {
    return fail("Approver certificate does not match its fingerprint");
  }
  if (now < cert.notBefore || now > cert.notAfter) {
    return fail("Approver certificate is not valid at this time");
  }

  const importParams = typeof alg.importParams === "function" ? alg.importParams(v.digestalg) : alg.importParams;
  const verifyParams = typeof alg.verifyParams === "function" ? alg.verifyParams(v.digestalg) : alg.verifyParams;
  let key;
  try {
    key = await crypto.subtle.importKey("spki", cert.spkiDer, importParams, false, ["verify"]);
  } catch (e) {
    return fail("Signature algorithm does not match the approver key");
  }

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      verifyParams,
      key,
      base64UrlToBytes(v.sigvalue),
      new TextEncoder().encode(approval.slice(0, approval.indexOf(SigvalueMarker)))
    );
  } catch (e) {
    valid = false;
  }
  if (!valid) {
    return fail("Approval signature is invalid");
  }
  return {
    ok: true,
    requestId: v.req,
    keyHash: v.kh,
    exp: Number(v.exp),
    name: v.name,
    approver: v.approver,
    approverCertificate: cert,
  };
}

// --- minimal DER reader for a PKCS#10 CertificationRequest ---------------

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
  return { tag, bytes: buf.subarray(offset, end), value: buf.subarray(offset + hdr, end) };
}

function derParse(buf) {
  const node = readTlv(buf, 0);
  if (node.bytes.length !== buf.length) {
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
    off += child.bytes.length;
  }
  return out;
}

const DerTag = { BIT_STRING: 0x03, OID: 0x06, SEQUENCE: 0x30, SET: 0x31, ctx: n => 0xa0 | n };

function derExpectTag(node, tag, what) {
  if (node.tag !== tag) {
    throw new Error(`DER: expected ${what || "tag"} 0x${tag.toString(16)}, got 0x${node.tag.toString(16)}`);
  }
  return node;
}

function derReadOid(node) {
  derExpectTag(node, DerTag.OID, "OID");
  const v = node.value;
  const parts = [];
  let val = 0;
  for (let i = 0; i < v.length; i++) {
    val = val * 128 + (v[i] & 0x7f);
    if (!(v[i] & 0x80)) {
      parts.push(val);
      val = 0;
    }
  }
  const first = parts.shift();
  const a = first < 80 ? Math.floor(first / 40) : 2;
  return [a, first - a * 40, ...parts].join(".");
}

function derReadBitString(node) {
  derExpectTag(node, DerTag.BIT_STRING, "BIT STRING");
  if (node.value[0] !== 0) {
    throw new Error("DER: BIT STRING with unused bits not supported");
  }
  return node.value.subarray(1);
}

function derReadString(node) {
  return new TextDecoder().decode(node.value);
}

/** Reads a PKCS#10 CSR: { spkiDer, challengePassword, infoDer, sigAlgOid, signature }. */
function parseCsr(csrDer) {
  const root = derExpectTag(derParse(csrDer), DerTag.SEQUENCE, "CertificationRequest");
  const [infoNode, sigAlgNode, sigNode] = derChildren(root);
  const info = derChildren(derExpectTag(infoNode, DerTag.SEQUENCE, "CertificationRequestInfo"));
  const spkiNode = info[2];
  let challengePassword = null;
  if (info[3] && info[3].tag === DerTag.ctx(0)) {
    for (const attr of derChildren(info[3])) {
      const [oidNode, setNode] = derChildren(attr);
      if (derReadOid(oidNode) === OidChallengePassword) {
        const vals = derChildren(setNode);
        if (vals.length !== 1 || challengePassword !== null) {
          throw new Error("CSR: ambiguous challengePassword");
        }
        challengePassword = derReadString(vals[0]);
      }
    }
  }
  return {
    spkiDer: spkiNode.bytes,
    challengePassword,
    infoDer: infoNode.bytes,
    sigAlgOid: derReadOid(derChildren(sigAlgNode)[0]),
    signature: derReadBitString(sigNode),
  };
}

/**
 * Step 4b, CA: match the new device's CSR to a verified approval.
 * Returns { ok, spkiDer } (the key to certify) or { ok: false, error }.
 */
async function matchCsrToApproval(csrDer, approval) {
  let csr;
  try {
    csr = parseCsr(csrDer);
  } catch (e) {
    return fail("Certificate request could not be read");
  }
  const alg = SigAlgOidToWebCrypto[csr.sigAlgOid];
  if (!alg) {
    return fail("Unsupported certificate request signature");
  }
  let pop = false;
  try {
    const key = await crypto.subtle.importKey("spki", csr.spkiDer, alg.importParams, false, ["verify"]);
    const signature = alg.componentLen ? derEcdsaSigToRaw(csr.signature, alg.componentLen) : csr.signature;
    pop = await crypto.subtle.verify(alg.verifyParams, key, signature, csr.infoDer);
  } catch (e) {
    pop = false;
  }
  if (!pop) {
    return fail("Certificate request is not signed by its own key");
  }
  if ((await keyHash(csr.spkiDer)) !== approval.keyHash) {
    return fail("Certificate request is for a different key than was approved");
  }
  if (csr.challengePassword !== approval.requestId) {
    return fail("Certificate request does not carry the approved request id");
  }
  return { ok: true, spkiDer: csr.spkiDer };
}

export const DoorWorksDeviceLink = {
  LinkScheme,
  ApproveScheme,
  confirmCode,
  keyHash,
  createLinkRequest,
  parseLinkRequest,
  createApproval,
  verifyApproval,
  parseCsr,
  matchCsrToApproval,
};
