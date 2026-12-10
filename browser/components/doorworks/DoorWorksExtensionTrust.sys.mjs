/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Verifies a signed manifest for a DoorWorks-bundled browser extension
 * package against the Contractor/Architect code-signing certificates
 * (2026-12-10 - Gantt chart "Built-in Extension: Check Code Signatures",
 * unassigned by name, due 05-Jan-2027 to 05-Mar-2027, scoped from what's
 * on the chart since nobody has described this feature in writing - see
 * docs/certificate-vault-auth.md for where this is flagged as a best
 * guess rather than a confirmed spec).
 *
 * This mirrors keeweb's own update-channel scheme (app/scripts/comp/app/
 * update-manifest.js + update-verify.js, scripts/sign-update-manifest.js),
 * which already does exactly this - embed code-signing certificates,
 * verify a detached signature over a small JSON manifest, require the
 * certificate to be within its validity dates - for keeweb's own update
 * channel. The manifest shape here is the same on purpose: an "id" field
 * (the extension's ID) in place of a "download" URL, otherwise identical
 * field-for-field, so a single signer script and a single mental model
 * covers both channels. See scripts/sign-extension-manifest.js (companion
 * Node script, mirrors keeweb's scripts/sign-update-manifest.js) and
 * test-extension-trust.js (repo root, mirrors test-device-link.js's
 * pattern of loading this file's real source against openssl fixtures).
 *
 * Scope actually built here, and why: certificate validity + signature
 * verification only - NOT OCSP revocation checking. Three reasons this is
 * a deliberate first slice, not an oversight:
 *   1. DoorWorksDoorLink.sys.mjs (the closest precedent in this file's own
 *      directory) made exactly the same call: its header says outright
 *      "Still not reproduced here: ... the OCSP/AIA extension readers -
 *      evaluateDoorLink() only needs leaf-certificate parsing, fingerprint
 *      matching and the one signature check." No AIA/OCSP parser exists
 *      anywhere in this Gecko-side codebase yet to build on.
 *   2. There is, as of 2026-12-10, no bundled DoorWorks extension anywhere
 *      in this tree to actually wire this into (checked: only stock
 *      Firefox system extensions under browser/extensions/common, and the
 *      generic, unused browser/app/distribution/ mechanism). Wiring a
 *      revocation check into real Gecko extension-loading/startup
 *      internals, sight unseen, with no way to build or run this browser
 *      from this sandbox, would be guessing at plumbing nobody can verify -
 *      the same caution already applied to the keeweb-side recovery-key
 *      and oiqp-client.js prototypes this session (both left intentionally
 *      unwired/unfinished rather than guessed at).
 *   3. A hard OCSP-fetch-fails-closed policy (what update-verify.js does)
 *      needs a live network fetch at the point of use, which in turn needs
 *      a real call site to know when "the point of use" even is for an
 *      extension (install time? every browser startup? both?) - a decision
 *      nobody has made for this feature yet.
 * So: this file is a tested, correct verification PRIMITIVE, not a
 * complete revocation-aware trust system, and is NOT wired into any
 * extension-loading code path. Flagged exactly like that in
 * docs/certificate-vault-auth.md.
 *
 * Porting notes (same as DoorWorksDoorLink.sys.mjs, copied here rather
 * than imported from it, to avoid coupling two independently-shipped
 * modules together over internal helpers neither has committed to as a
 * stable shared API):
 *  - atob/btoa are globals here; no Buffer, everything is Uint8Array.
 *  - crypto.subtle.verify() is async.
 *  - WebCrypto's ECDSA verify takes raw r||s directly - no DER/IEEE-P1363
 *    option needed, unlike Node's crypto.verify().
 */

const DerTag = {
  BIT_STRING: 0x03,
  UTC_TIME: 0x17,
  GENERALIZED_TIME: 0x18,
  SEQUENCE: 0x30,
  ctx: n => 0xa0 | n,
};

// sigalg -> WebCrypto import/verify params. Covers the two key types
// keeweb's own update-cert-*.pem certificates actually use (RSA, EC);
// mirrors update-verify.js's signatureMatches(), which picks between
// "ecdsa" and "rsa" off the certificate's own key type rather than a
// separate declared algorithm field in the manifest.
const Algorithms = {
  ec: {
    importParams: { name: "ECDSA", namedCurve: "P-384" },
    verifyParams: { name: "ECDSA", hash: "SHA-256" },
  },
  rsa: {
    importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    verifyParams: { name: "RSASSA-PKCS1-v1_5" },
  },
};

// The real, currently-valid Contractor code-signing certificate (same one
// keeweb's app/resources/update-cert-contractor.pem embeds - see
// scripts/sign-extension-manifest.js's header for why reusing the same
// identity for both channels is deliberate). Embedded as a string constant,
// not read from a file at runtime: unlike keeweb (Electron, Launcher.req
// ('fs')), a Gecko privileged script has no plain filesystem access this
// cheap, and this is the same pattern DoorWorksDoorLink.sys.mjs and
// DoorWorksDeviceLink.sys.mjs would need too if either ever embedded a
// certificate directly (today neither does - they take a resolved
// certificate from a caller instead). The Architect slot has no real
// certificate yet, same as keeweb's own update-cert-architect.pem
// placeholder - add it here once Martin/Kevin issue one.
//
// NOT consulted by anything in this file itself - verifyExtensionManifest()
// takes certPems as a parameter, same as update-verify.js's
// verifyManifestSignatures(), so a caller decides what to trust. This
// export exists so a future caller that wires this module into a real
// extension-loading path doesn't have to go solve "how do I read a PEM
// file from a Gecko privileged script" from scratch.
export const EmbeddedCertPems = [
  `-----BEGIN CERTIFICATE-----
MIIFkzCCBHugAwIBAgITCAYfyzfUKfnfmVaFf9CeQ1BHQTANBgkqhkiG9w0BAQsF
ADBIMUYwRAYDVQQDDD1DaXR5IG9mIE9zbWlvIFZpdGFsIFJlY29yZHMgRGVwYXJ0
bWVudCBVdGlsaXR5IGFuZCBSZWxhdGVkIENBMB4XDTI2MDkxNDE0MDIyMVoXDTI4
MDkxNDE0MDIyMVowKDEmMCQGA1UEAwwdTnVtYmVyIFBsYXRlIENlcnRpZmljYXRl
IG5yUWwwggIiMA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQDLhebdp3N8s4Sj
AFyHTtA6wBRhOa9mJWuSXsh+O/2JLR9+8NOGzr4+thI0Horww2Rdwcq24KeA2Bmv
I7yMtaDsUzI18h/OEP1i+I1ZyzTCsrPyS3mdKgJcmKBNeBz50qVIS4Fv8FTNRyqX
X+uwcf+pbiNr0w6P2fVcngBXLKBGQ8AXl9r26hTqB2+Ioce3xGT3mmBQW6K5IJKY
kvim8wWWjtIUPNL5YwVJSnrHsmG2rKboDOlt0R1SMpvCNR/MhaAhA5CCYTuntRns
7YaTvvkZCthCMO9SPIdaFmJPxCnCK1/GA9GlIEJTbbkv5sJmBB0aqXlw7/eqOVXD
i4OUai3ZIfNPzre9MCswTFgyoI8RNuy/iyneEPIF9XuaUXMtxN563HN7Pyz3rNA/
POipNtVIFmLFdHoVK4F7cgSwvq3n3hLer/64Q1Ffct03NApSTg2/0gvpGF/nTO5f
XcU26q8nPQVFvwDeTXa2otgZZDw2VmKtuvvClrGiA9Snm4TlKFBwSfMLRpiHjR5F
I2s7K/AGAsXW+C5f+R5g9N+ibOSV5ldXKEqACVPIexZj8daeWqek846NH8VAjOo3
vf+Qn8FvV0pDU6k5S6koJGEQ/RRUmCSGYJBg6+vjR3RJ5s2mgpVFjW/N9hbIhGX9
aIOUlXyrLx+2uTZyrlcRMcCGR9kh+QIDAQABo4IBlDCCAZAwCQYDVR0TBAIwADAd
BgNVHQ4EFgQUY2rWbCN+znm4x2uL4DlBmqgOriYwHwYDVR0jBBgwFoAU8xbZTB1o
evI2tZS7JJJWDoSSX60wDgYDVR0PAQH/BAQDAgO4MBMGA1UdJQQMMAoGCCsGAQUF
BwMCMHEGA1UdIARqMGgwZgYIKwYBBAGB+H0wWjAqBggrBgEFBQcCARYeaHR0cDov
L29zbWlvLmNoL2Jhc2ljX2Nwcy5odG1sMCwGCCsGAQUFBwIBFiBodHRwOi8vb3Nt
aW8uY2gvdXRpbGl0eV9jcHMuaHRtbDA4BgNVHR8EMTAvMC2gK6AphidodHRwczov
L3N0YWdpbmcuY2Eub3NtaW8uY2gvdXRpbGl0eS5jcmwwcQYIKwYBBQUHAQEEZTBj
MCwGCCsGAQUFBzABhiBodHRwczovL3N0YWdpbmcuY2Eub3NtaW8uY2gvb2NzcDAz
BggrBgEFBQcwAoYnaHR0cHM6Ly9zdGFnaW5nLmNhLm9zbWlvLmNoL3V0aWxpdHku
Y2VyMA0GCSqGSIb3DQEBCwUAA4IBAQDIVGQUXLIEJLfP2OphD+ySjkQKHok8Zfey
EEzZWZgx7Llkmc+1tPdiTgsyi1uWjp8uw2wXyuOOEGf3CEePGprgn0wgOXXPrVqR
FkThESQisiY/bnH+fad/LHIEB9JNZlioL1G35oWgyxT9usB6AZ1gkjlVFV35jKif
Yr9mPILu0qYROCG62vraKbXYeDCiaFDuwC2cs63st3Zg25XeRXek0a7AzQ3c90vQ
Gy3Lr88fw1LEa6+SEJgYRa3wJzYau/D24dNGnx2aEsKPUjdri8+7qQQtC4SLl/YX
45CkYt5TfgpaIspwGLQgvqlT1ikhV5a+a8gExaiY57sBa+u6bc/B
-----END CERTIFICATE-----`
];

// --- minimal DER reader: just enough for an X.509 leaf certificate's
//     SPKI + validity dates (same subset DoorWorksDoorLink.sys.mjs reads,
//     copied rather than imported - see header). --------------------------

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

function derExpectTag(node, tag, what) {
  if (node.tag !== tag) {
    throw new Error(`DER: expected ${what || "tag"} 0x${tag.toString(16)}, got 0x${node.tag.toString(16)}`);
  }
  return node;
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

/** Leaf-certificate fields this module needs: spkiDer, notBefore/notAfter, der. */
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

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function base64ToBytes(s) {
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

/** Same field set, same JSON.stringify shape, as keeweb's manifestSigningInput(). */
const ManifestFields = ["id", "version", "date", "assets"];

function extensionManifestSigningInput(manifest) {
  const payload = {};
  for (const field of ManifestFields) {
    payload[field] = manifest[field];
  }
  return new TextEncoder().encode(JSON.stringify(payload));
}

function validateExtensionManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    return "Extension manifest is not an object";
  }
  if (typeof manifest.id !== "string" || !manifest.id) {
    return "Bad id in extension manifest";
  }
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    return "Bad version in extension manifest";
  }
  if (typeof manifest.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(manifest.date)) {
    return "Bad date in extension manifest";
  }
  const assets = manifest.assets;
  if (!assets || typeof assets !== "object" || Array.isArray(assets)) {
    return "Bad assets in extension manifest";
  }
  for (const [name, digest] of Object.entries(assets)) {
    if (!/^[\w.-]+$/.test(name) || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
      return "Bad asset entry in extension manifest";
    }
  }
  const sigs = manifest.signatures;
  if (!Array.isArray(sigs) || sigs.length === 0) {
    return "Missing signatures in extension manifest";
  }
  for (const sig of sigs) {
    if (
      !sig ||
      typeof sig.signer !== "string" ||
      !/^[0-9a-f]{64}$/.test(sig.signer) ||
      typeof sig.value !== "string" ||
      !/^[A-Za-z0-9+/]+=*$/.test(sig.value)
    ) {
      return "Bad signature entry in extension manifest";
    }
  }
  return null;
}

async function certFingerprint(certOrPem) {
  return bytesToHex(await sha256(toDer(certOrPem)));
}

async function signatureMatches(cert, data, signatureBase64) {
  for (const kind of ["ec", "rsa"]) {
    const alg = Algorithms[kind];
    let key;
    try {
      key = await crypto.subtle.importKey("spki", cert.spkiDer, alg.importParams, false, ["verify"]);
    } catch (e) {
      continue; // SPKI key type doesn't match this algorithm; try the other.
    }
    try {
      if (await crypto.subtle.verify(alg.verifyParams, key, base64ToBytes(signatureBase64), data)) {
        return true;
      }
    } catch (e) {
      // fall through - wrong algorithm for this key, not a verification failure
    }
  }
  return false;
}

/**
 * Verifies a signed extension manifest against a list of trusted
 * code-signing certificates (PEM). No OCSP check - see file header.
 *
 *   required (default 1) - how many of certPems must have a verifying
 *   signature; the list format (same as update-verify.js) leaves room for
 *   a later "Contractor AND Architect must both sign" rule with no format
 *   change.
 *
 * Returns { signers: [{ fingerprint }] }, or throws listing why if fewer
 * than `required` certificates passed.
 */
async function verifyExtensionManifest({ manifest, certPems, now = new Date(), required = 1 }) {
  const problem = validateExtensionManifest(manifest);
  if (problem) {
    throw new Error(problem);
  }
  const data = extensionManifestSigningInput(manifest);
  const signers = [];
  const problems = [];

  for (const pem of certPems) {
    let cert;
    try {
      cert = parseCertificate(pem);
    } catch (e) {
      problems.push(`embedded certificate could not be read: ${e.message}`);
      continue;
    }
    const fingerprint = await certFingerprint(pem);
    const short = fingerprint.slice(0, 12);
    const sigs = manifest.signatures.filter(s => s.signer === fingerprint);
    if (!sigs.length) {
      continue;
    }
    let matched = false;
    for (const s of sigs) {
      if (await signatureMatches(cert, data, s.value)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      problems.push(`signature from ${short} does not verify`);
      continue;
    }
    if (now < cert.notBefore || now > cert.notAfter) {
      problems.push(`certificate ${short} is not within its validity dates`);
      continue;
    }
    signers.push({ fingerprint });
  }

  if (signers.length < required) {
    throw new Error(
      problems.length
        ? `Extension package not trusted: ${problems.join("; ")}`
        : "Extension package is not signed by a trusted code-signing certificate"
    );
  }
  return { signers };
}

/**
 * Hashes a package's bytes and checks the result against the manifest's
 * assets entry for `assetName`, so a caller can confirm the actual bytes
 * on disk match what was signed (the signature alone only proves the
 * manifest was signed, not that these particular bytes are the asset it
 * names).
 */
async function verifyExtensionPackageDigest(manifest, assetName, packageBytes) {
  const expected = manifest.assets && manifest.assets[assetName];
  if (!expected) {
    throw new Error(`Extension manifest has no entry for ${assetName}`);
  }
  const actual = bytesToHex(await sha256(packageBytes));
  if (actual !== expected) {
    throw new Error(`${assetName} does not match the digest in its manifest`);
  }
  return true;
}

export const DoorWorksExtensionTrust = {
  ManifestFields,
  Algorithms,
  EmbeddedCertPems,
  extensionManifestSigningInput,
  validateExtensionManifest,
  certFingerprint,
  verifyExtensionManifest,
  verifyExtensionPackageDigest,
  parseCertificate,
};
