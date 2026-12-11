/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * "Building Permit Issued?" page-code signature chain verification
 * (2026-12-11, spec v08 p.8 + Kevin's Dec 11 12:03am email).
 *
 * Spec text this builds against (p.8, "Implementation Notes - 'Building
 * Permit Issued?'"): "The page code will be digitally signed (signature
 * chain) by the Contractor and the Architect and an Osmio Building
 * Inspector. The signatures include a timestamp, a stapled OCSP response,
 * and a stapled OIQP response... The signatures on the code will be
 * verified by a built-in web extension using content scripts." Kevin's
 * Dec 11 email reframes "Design the Lobby" as mostly this piece - the
 * Lobby page itself is content he's authoring separately, not something
 * this browser renders.
 *
 * PLACED AS A CONTENT-SCRIPT-COMPATIBLE FILE DELIBERATELY: unlike
 * DoorWorksDoorLink.sys.mjs/DoorWorksExtensionTrust.sys.mjs (privileged
 * chrome code, imported via moz-src:///), this module only ever touches
 * crypto.subtle/atob/TextEncoder/TextDecoder - ordinary web-content APIs a
 * WebExtension content script has, nothing Gecko-privileged. That's
 * deliberate: this is meant to run against untrusted page content fetched
 * from arbitrary AES pages, so it belongs in the isolated, lower-privilege
 * content-script world the spec itself calls for, not browser chrome.
 *
 * NOT YET WIRED IN, same honest-primitive-first posture as
 * DoorWorksExtensionTrust.sys.mjs (§41) and the removed mTLS primitive
 * before it: no manifest.json/content_scripts registration exists yet to
 * actually inject this into a loaded AES page, and no "Initial Evaluation"
 * panel (spec p.6/p.8) exists in the UI yet to show its result. Both are
 * real, separate pieces of work - this is the verification logic itself,
 * tested in isolation (test-page-signature.js, repo root), same pattern
 * test-extension-trust.js already established for the sibling module.
 *
 * Wire format this verifies: keeweb's own already-built HTML clearsign
 * format (app/scripts/comp/app/sign-envelope.js's clearsign()/
 * extractClearsigned(), Kevin's Nov 16/17 emails) - "<!-- -----BEGIN OSMIO
 * SIGNED MESSAGE----- / Hash: SHA256 --> [payload] <!-- -----BEGIN OSMIO
 * SIGNATURE----- [base64 signatureInfo] -----END OSMIO SIGNATURE----- -->".
 * The parsing logic below is a content-script-compatible port of that
 * file's extractClearsigned() (copied rather than imported - sign-envelope.js
 * lives in the keeweb repo, a different shipped artifact; see
 * DoorWorksExtensionTrust.sys.mjs's own header for why this codebase
 * copies rather than cross-imports between independently-shipped modules).
 *
 * THE ONE GENUINE SPEC GAP, flagged rather than guessed past: nothing
 * anywhere defines a wire format for THREE independent signers (Contractor
 * + Architect + Building Inspector) sharing one page - the existing
 * clearsign format only ever defined a single signature block. This module
 * resolves that by treating the signatures as NESTED clearsign blocks -
 * the outermost signer's "payload" is itself another signer's full
 * clearsigned block, recursively, down to the real page content with no
 * markers left. This needed no new wire format (every individual block is
 * byte-for-byte the format Kevin already approved), but the "wrap in this
 * order, nested like this" convention itself is an assumption this file is
 * making, not something confirmed by a spec or email. Worth confirming
 * with Kevin before any real AES page is actually signed this way.
 *
 * Trust model, deliberately matching DoorWorksExtensionTrust.sys.mjs
 * exactly (see that file's header): each signer's own embedded certificate
 * is checked for an EXACT match against one of three small, named,
 * embedded trusted-certificate lists (Contractor/Architect/
 * BuildingInspector) - not a CA chain-of-trust walk. This mirrors how
 * every other trust decision in this codebase already works (extension
 * manifests, keeweb's own update channel) - a short embedded allowlist,
 * not PKI path validation. Only the Contractor slot has a real certificate
 * today (reused verbatim from DoorWorksExtensionTrust.EmbeddedCertPems,
 * since it's the same identity for the same reason that file's header
 * explains); Architect and Building Inspector are empty placeholders -
 * nobody has issued those certificates yet.
 *
 * Fail-open posture, same as everywhere else in this codebase
 * (devAllowedHttpsHosts, decideAccess's "enroll" path, the OIQP
 * fail-open Kevin specified Dec 10): a page with NO signature blocks at
 * all - true of every real AES page today, since nothing is actually
 * signed yet - returns { unsigned: true }, distinct from { ok: false }, so
 * a caller can treat "not yet signed" as non-blocking (matching the spec's
 * own "Initial Evaluation panel... shown for a short time the first time
 * that an AES is visited. It won't display any more after that unless the
 * occupant permit can't be verified" - i.e. this is meant to be lenient
 * while the signing infrastructure matures, not a hard gate from day one).
 * A page that HAS signature blocks but fails to verify, or is missing a
 * required role, returns { ok: false } - that's the real "permit not
 * verifiable, hide the content" case.
 */

// ---------------------------------------------------------------------------
// DER reader (copied from DoorWorksExtensionTrust.sys.mjs - same subset,
// same reasoning for copying rather than importing).

const DerTag = {
    SEQUENCE: 0x30,
    UTC_TIME: 0x17,
    GENERALIZED_TIME: 0x18,
    ctx: n => 0xa0 | n
};

function readTlv(buf, offset = 0) {
    if (offset + 2 > buf.length) {
        throw new Error('DER: truncated header');
    }
    const tag = buf[offset];
    if ((tag & 0x1f) === 0x1f) {
        throw new Error('DER: multi-byte tags not supported');
    }
    let len = buf[offset + 1];
    let hdr = 2;
    if (len & 0x80) {
        const n = len & 0x7f;
        if (n === 0 || n > 4) {
            throw new Error('DER: unsupported length encoding');
        }
        if (offset + 2 + n > buf.length) {
            throw new Error('DER: truncated length');
        }
        len = 0;
        for (let i = 0; i < n; i++) {
            len = len * 256 + buf[offset + 2 + i];
        }
        hdr += n;
    }
    const end = offset + hdr + len;
    if (end > buf.length) {
        throw new Error('DER: value runs past end of input');
    }
    return { tag, start: offset, end, bytes: buf.subarray(offset, end), value: buf.subarray(offset + hdr, end) };
}

function derParse(buf) {
    const node = readTlv(buf, 0);
    if (node.end !== buf.length) {
        throw new Error('DER: trailing data');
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
        throw new Error(`DER: expected ${what || 'tag'} 0x${tag.toString(16)}, got 0x${node.tag.toString(16)}`);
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

function toDer(certOrPem) {
    if (typeof certOrPem !== 'string') {
        return certOrPem instanceof Uint8Array ? certOrPem : new Uint8Array(certOrPem);
    }
    const b64 = certOrPem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
    return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

function parseCertificate(certOrPem) {
    const der = toDer(certOrPem);
    const root = derExpectTag(derParse(der), DerTag.SEQUENCE, 'Certificate');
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
        notAfter: derReadTime(validity[1])
    };
}

// ---------------------------------------------------------------------------
// Signature verification (copied from DoorWorksExtensionTrust.sys.mjs).

const Algorithms = {
    ec: {
        importParams: { name: 'ECDSA', namedCurve: 'P-384' },
        verifyParams: { name: 'ECDSA', hash: 'SHA-256' }
    },
    rsa: {
        importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        verifyParams: { name: 'RSASSA-PKCS1-v1_5' }
    }
};

async function sha256(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(digest);
}

function bytesToHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function base64ToBytes(s) {
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function certFingerprint(certOrPem) {
    return bytesToHex(await sha256(toDer(certOrPem)));
}

async function signatureMatches(cert, data, signatureBase64) {
    for (const kind of ['ec', 'rsa']) {
        const alg = Algorithms[kind];
        let key;
        try {
            key = await crypto.subtle.importKey('spki', cert.spkiDer, alg.importParams, false, ['verify']);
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

// ---------------------------------------------------------------------------
// Trusted certificates by role. Contractor reuses the real, currently-valid
// certificate DoorWorksExtensionTrust.sys.mjs already embeds (same identity,
// same reason - see that file's header). Architect/BuildingInspector have no
// real certificate yet.
const TrustedCertsByRole = {
    Contractor: [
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
    ],
    Architect: [],
    BuildingInspector: []
};

// ---------------------------------------------------------------------------
// Clearsign block parsing (ported from keeweb's app/scripts/comp/app/
// sign-envelope.js - see this file's header for why copied, not imported).

const MARK_SIGNED = '-----BEGIN OSMIO SIGNED MESSAGE-----';
const MARK_HASH = 'Hash: SHA256';
const MARK_SIG_BEGIN = '-----BEGIN OSMIO SIGNATURE-----';
const MARK_SIG_END = '-----END OSMIO SIGNATURE-----';

function normalizeNewlines(text) {
    return String(text).replace(/\r\n?/g, '\n');
}

/** The exact bytes that were hashed and signed - sign-envelope.js's
 * clearsignSigningInput(), same definition. */
function clearsignSigningInput(text) {
    return normalizeNewlines(text);
}

function styleFor(type) {
    switch (type) {
        case 'html':
            return { header: ['<!--', MARK_SIGNED, MARK_HASH, '-->'], footerMarker: '<!--' };
        case 'javascript':
            return { header: ['/*', MARK_SIGNED, MARK_HASH, '*/'], footerMarker: '/*' };
        case 'php':
            return { header: ['<?php /*', MARK_SIGNED, MARK_HASH, '*/ ?>'], footerMarker: '<?php /*' };
        case 'python':
        case 'shell':
            return { header: ['# ' + MARK_SIGNED, '# ' + MARK_HASH], footerMarker: null, linePrefix: '# ' };
        case 'text':
            return { header: [MARK_SIGNED, MARK_HASH, ''], footerMarker: null };
        default:
            throw new Error(`Unknown content type: ${type}`);
    }
}

function stripMarker(line) {
    return line.replace(/^(<\?php \/\*|<!--|\/\*|# )/, '');
}

function typeFromMarkerLines(markerLine, lineBefore) {
    if (markerLine.startsWith('# ')) {
        return 'python'; // python and shell share a style - either is fine for parsing purposes
    }
    switch (lineBefore) {
        case '<!--':
            return 'html';
        case '/*':
            return 'javascript';
        case '<?php /*':
            return 'php';
        default:
            return 'text';
    }
}

/**
 * Finds and parses exactly ONE clearsigned block in `text` - the
 * outermost/first one found. Returns null if none is present (caller
 * decides what "no signature block" means - see this file's header on
 * fail-open for "unsigned" pages).
 *
 * Port of sign-envelope.js's extractClearsigned(), minus the fromBase64
 * injection (atob is a global here, always available to a content script).
 */
function extractOneClearsignedBlock(wrapped) {
    const lines = normalizeNewlines(wrapped).split('\n');
    const h = lines.findIndex(l => stripMarker(l) === MARK_SIGNED);
    if (h === -1) {
        return null;
    }
    let f = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
        if (stripMarker(lines[i]) === MARK_SIG_BEGIN) {
            f = i;
            break;
        }
    }
    if (f === -1 || f <= h) {
        return null;
    }
    let e = -1;
    for (let i = f + 1; i < lines.length; i++) {
        if (stripMarker(lines[i]) === MARK_SIG_END) {
            e = i;
            break;
        }
    }
    if (e === -1) {
        return null;
    }
    const type = typeFromMarkerLines(lines[h], lines[h - 1]);
    const style = styleFor(type);
    const markerPos = style.header.findIndex(l => stripMarker(l) === MARK_SIGNED);
    const headerStart = h - markerPos;
    const footerMarkerOffset = style.footerMarker ? 1 : 0; // the opening-comment line before MARK_SIG_BEGIN, if any
    const body = lines.slice(headerStart + style.header.length, f - footerMarkerOffset);
    const b64 = lines
        .slice(f + 1, e)
        .map(l => stripMarker(l).trim())
        .join('');
    let signatureInfo;
    try {
        signatureInfo = JSON.parse(atob(b64));
    } catch (err) {
        throw new Error(`Signature block's base64/JSON payload is malformed: ${err.message}`);
    }
    return { type, payload: body.join('\n'), signatureInfo };
}

// ---------------------------------------------------------------------------
// Chain verification.

const RequiredRoles = ['Contractor', 'Architect', 'BuildingInspector'];

/** Which trusted-cert role (if any) a signer's own embedded certificate
 * exactly matches, by fingerprint - same "exact allowlist match" trust
 * model as DoorWorksExtensionTrust.sys.mjs, not a CA chain walk. */
async function roleForCertificate(certPem) {
    const fp = await certFingerprint(certPem);
    for (const role of RequiredRoles) {
        for (const trustedPem of TrustedCertsByRole[role]) {
            if ((await certFingerprint(trustedPem)) === fp) {
                return role;
            }
        }
    }
    return null;
}

/**
 * Verifies the nested Contractor/Architect/Building-Inspector signature
 * chain on an AES page's raw source text.
 *
 * Returns one of:
 *   { unsigned: true } - no signature block found at all (today's reality
 *     for every real AES page - see this file's header for why this is
 *     NOT the same as a verification failure).
 *   { ok: true, signers: { Contractor: fp, Architect: fp, BuildingInspector: fp },
 *     finalPayload } - all three required roles present and verified; the
 *     signed content with every wrapper peeled off.
 *   { ok: false, error, signers: {...partial...} } - at least one block
 *     was found, but the chain didn't fully verify (bad signature,
 *     untrusted/unknown certificate, missing role, or a malformed block).
 */
async function verifyPageSignatureChain(pageSource, { now = new Date(), maxDepth = RequiredRoles.length } = {}) {
    // "No signature block at all" (unsigned:true) and "found a block but
    // couldn't parse it" (ok:false) are deliberately different outcomes -
    // see this file's header on the fail-open posture. Checked once,
    // up front, the same way the loop below checks on every later
    // iteration (both paths go through the same try/catch for exactly
    // that reason - a malformed block must never be silently treated as
    // "unsigned").
    let first;
    try {
        first = extractOneClearsignedBlock(pageSource);
    } catch (e) {
        return { ok: false, error: `Malformed signature block: ${e.message}`, signers: {} };
    }
    if (!first) {
        return { unsigned: true };
    }

    let current = pageSource;
    const signers = {};
    let depth = 0;

    while (true) {
        let block;
        try {
            block = extractOneClearsignedBlock(current);
        } catch (e) {
            return { ok: false, error: `Malformed signature block: ${e.message}`, signers };
        }
        if (!block) {
            break; // no more wrapper blocks - `current` is the fully-unwrapped page content
        }
        depth++;
        if (depth > maxDepth) {
            return { ok: false, error: `More than ${maxDepth} nested signature blocks - refusing to recurse further`, signers };
        }

        const { payload, signatureInfo } = block;
        if (!signatureInfo || typeof signatureInfo.signatureValue !== 'string' || !signatureInfo.certificate) {
            return { ok: false, error: 'Signature block is missing signatureValue/certificate', signers };
        }

        let cert;
        try {
            cert = parseCertificate(signatureInfo.certificate);
        } catch (e) {
            return { ok: false, error: `Signer certificate could not be read: ${e.message}`, signers };
        }

        const role = await roleForCertificate(signatureInfo.certificate);
        if (!role) {
            return { ok: false, error: 'Signer certificate is not one of the trusted Contractor/Architect/Building Inspector certificates', signers };
        }
        if (signers[role]) {
            return { ok: false, error: `${role} signed more than once in the same chain`, signers };
        }

        const data = new TextEncoder().encode(clearsignSigningInput(payload));
        const verified = await signatureMatches(cert, data, signatureInfo.signatureValue);
        if (!verified) {
            return { ok: false, error: `${role}'s signature does not verify`, signers };
        }
        if (now < cert.notBefore || now > cert.notAfter) {
            return { ok: false, error: `${role}'s certificate is not within its validity dates`, signers };
        }

        signers[role] = await certFingerprint(signatureInfo.certificate);
        current = payload;
    }

    const missing = RequiredRoles.filter(role => !signers[role]);
    if (missing.length) {
        return { ok: false, error: `Missing required signer(s): ${missing.join(', ')}`, signers };
    }

    return { ok: true, signers, finalPayload: current };
}

export const DoorWorksPageSignature = {
    RequiredRoles,
    TrustedCertsByRole,
    clearsignSigningInput,
    extractOneClearsignedBlock,
    roleForCertificate,
    verifyPageSignatureChain,
    parseCertificate,
    certFingerprint
};
