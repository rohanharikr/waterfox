#!/usr/bin/env node
/**
 * WebCrypto-port parity test for
 * browser/components/doorworks/DoorWorksDeviceLink.sys.mjs (second-device
 * enrollment: new device makes a key pair and shows a QR code; the first
 * device's Foundational ID Pair approves it; the new device sends its own
 * CSR to the CA, carrying the approved request id).
 *
 * Mirrors keeweb's scripts/test-device-link.js case-by-case (same section
 * numbering below), adapted for this module's differences from the Node
 * original: createApproval()/verifyApproval()/matchCsrToApproval() are
 * async WebCrypto calls with no explicit crypto param (crypto.subtle is a
 * global here), createApproval() takes a CryptoKey rather than a Node
 * KeyObject, and resolveFoundational() must return the certificate
 * already parsed into { der, spkiDer, notBefore, notAfter } rather than
 * raw DER/PEM (see that function's own header comment for why). Adds one
 * case beyond the original: an ECDSA-P384 Foundational approval, which
 * neither the Node version's test nor this port had covered before.
 *
 * Loose script, same convention as test-door-link-pq.js at this repo's
 * root: not part of any build, run by hand with plain Node
 * (`node test-device-link.js`). Builds its own fixtures with openssl and
 * Node's crypto/X509Certificate (not a cross-repo interop check against
 * keeweb, since no keeweb-side script signs this module's approval format
 * today - unlike door links, which keeweb's sign-door-link.js produces).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
    if (cond) {
        pass++;
        console.log(`  ok   ${name}`);
    } else {
        fail++;
        console.log(`  FAIL ${name}${detail ? '\n       ' + detail : ''}`);
    }
}

const repoRoot = __dirname;
const tmp = fs.mkdtempSync(path.join(repoRoot, '.devicelink-test-'));
const ssl = (args) => execFileSync('openssl', args, { cwd: tmp, stdio: 'pipe' });
const p = (f) => path.join(tmp, f);

// DoorWorksDeviceLink.sys.mjs imports DoorWorksDoorLink.sys.mjs via Gecko's
// privileged "moz-src:///..." module scheme, which plain Node doesn't
// resolve. Load a rewritten copy (specifier swapped for a real file://
// URL to the actual file, left untouched in place) rather than editing
// the real module - same reasoning as test-door-link-pq.js not mutating
// DoorWorksDoorLink.sys.mjs itself.
async function loadDeviceLink() {
    const srcDir = path.join(repoRoot, 'browser/components/doorworks');
    const doorLinkUrl = pathToFileURL(path.join(srcDir, 'DoorWorksDoorLink.sys.mjs')).href;
    const src = fs
        .readFileSync(path.join(srcDir, 'DoorWorksDeviceLink.sys.mjs'), 'utf8')
        .replace(
            '"moz-src:///browser/components/doorworks/DoorWorksDoorLink.sys.mjs"',
            JSON.stringify(doorLinkUrl)
        );
    const modDir = fs.mkdtempSync(path.join(repoRoot, '.devicelink-mod-'));
    const modFile = path.join(modDir, 'DoorWorksDeviceLink.mjs');
    fs.writeFileSync(modFile, src);
    const mod = await import(pathToFileURL(modFile).href);
    return { DoorWorksDeviceLink: mod.DoorWorksDeviceLink, modDir };
}

function keyPair(name, args) {
    const key = p(`${name}.key`);
    ssl(['genpkey', ...args, '-out', key]);
    return key;
}
function selfCertDer(name, keyFile) {
    const cert = p(`${name}.pem`);
    ssl(['req', '-new', '-x509', '-key', keyFile, '-subj', `/CN=${name}`, '-out', cert, '-days', '30']);
    return new crypto.X509Certificate(fs.readFileSync(cert)).raw;
}
function csr(name, keyFile, challenge, digest = 'sha256') {
    const cfg = p(`${name}.cnf`);
    fs.writeFileSync(
        cfg,
        `[req]\ndistinguished_name=dn\nprompt=no\n${
            challenge ? 'attributes=attrs\n' : ''
        }[dn]\nCN=${name}\n` + (challenge ? `[attrs]\nchallengePassword=${challenge}\n` : '')
    );
    const out = p(`${name}.csr`);
    ssl(['req', '-new', '-key', keyFile, '-config', cfg, `-${digest}`, '-outform', 'DER', '-out', out]);
    return new Uint8Array(fs.readFileSync(out));
}
const spkiOf = (keyFile) =>
    new Uint8Array(crypto.createPublicKey(fs.readFileSync(keyFile)).export({ type: 'spki', format: 'der' }));
const fp = (der) => crypto.createHash('sha256').update(Buffer.from(der)).digest('base64url');

/** Certificate shape verifyApproval's resolveFoundational must return. */
function certInfo(der) {
    const x5 = new crypto.X509Certificate(der);
    return {
        der,
        spkiDer: new Uint8Array(x5.publicKey.export({ type: 'spki', format: 'der' })),
        notBefore: new Date(x5.validFrom),
        notAfter: new Date(x5.validTo)
    };
}

/** Imports an openssl-generated private key as a signing CryptoKey. */
async function importForSign(keyFile, webcryptoAlg) {
    const pkcs8 = crypto.createPrivateKey(fs.readFileSync(keyFile)).export({ type: 'pkcs8', format: 'der' });
    return crypto.subtle.importKey('pkcs8', pkcs8, webcryptoAlg, false, ['sign']);
}

async function main() {
    const { DoorWorksDeviceLink: L, modDir } = await loadDeviceLink();
    const now = new Date();
    const ec256 = ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256'];
    const ec384 = ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-384'];
    const rsa = ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'];

    const newKeyFile = keyPair('newdev', ec256);
    const found256KeyFile = keyPair('found-ec256', ec256);
    const found256CertDer = selfCertDer('found-ec256', found256KeyFile);
    const found384KeyFile = keyPair('found-ec384', ec384);
    const found384CertDer = selfCertDer('found-ec384', found384KeyFile);
    const foundRsaKeyFile = keyPair('found-rsa', rsa);
    const foundRsaCertDer = selfCertDer('found-rsa', foundRsaKeyFile);

    const certs = new Map([
        [fp(found256CertDer), certInfo(found256CertDer)],
        [fp(found384CertDer), certInfo(found384CertDer)],
        [fp(foundRsaCertDer), certInfo(foundRsaCertDer)]
    ]);
    const resolveFoundational = (f) => certs.get(f) || null;

    const found256Key = await importForSign(found256KeyFile, { name: 'ECDSA', namedCurve: 'P-256' });
    const found384Key = await importForSign(found384KeyFile, { name: 'ECDSA', namedCurve: 'P-384' });
    const foundRsaKey = await importForSign(foundRsaKeyFile, { name: 'RSA-PSS', hash: 'SHA-256' });

    console.log('1. New device shows a code');
    const req = await L.createLinkRequest({ spkiDer: spkiOf(newKeyFile), name: 'Rohans-iPhone', now });
    check(
        'QR text is short enough to scan easily',
        req.qr.length < 150,
        `${req.qr.length}: ${req.qr}`
    );
    check('key hash is SHA-256 of the public key', req.keyHash === fp(spkiOf(newKeyFile)));
    check('check code is 6 digits', /^\d{6}$/.test(req.confirmCode));
    let threw = false;
    try {
        await L.createLinkRequest({ spkiDer: spkiOf(newKeyFile), name: 'bad name!', now });
    } catch (e) {
        threw = true;
    }
    check('unsafe device names are refused', threw);

    console.log('2. First device reads it (untrusted)');
    const link = L.parseLinkRequest(req.qr, { now });
    check(
        'parses, and both screens show the same check code',
        link.ok && link.confirmCode === req.confirmCode,
        JSON.stringify(link)
    );
    check(
        'expired code is refused',
        !L.parseLinkRequest(req.qr, { now: new Date(now.getTime() + 11 * 60e3) }).ok
    );
    check(
        'expiry too far ahead is refused',
        !L.parseLinkRequest(req.qr.replace(/exp=\d+/, `exp=${Math.floor(now / 1000) + 3600}`), {
            now
        }).ok
    );
    check(
        'extra or reordered fields are refused',
        !L.parseLinkRequest(req.qr + '&x=1', { now }).ok &&
            !L.parseLinkRequest(req.qr.replace('v=1&req', 'req').replace('&name', '&v=1&name'), {
                now
            }).ok
    );
    check(
        'other schemes are refused',
        !L.parseLinkRequest(req.qr.replace('doorworks-link:', 'doorworks:'), { now }).ok
    );

    console.log('3. First device signs the approval; CA checks it');
    for (const [label, key, certDer] of [
        ['P-256', found256Key, found256CertDer],
        ['P-384', found384Key, found384CertDer],
        ['RSA-PSS', foundRsaKey, foundRsaCertDer]
    ]) {
        const approval = await L.createApproval(link, {
            foundationalKey: key,
            foundationalCertDer: certDer
        });
        const v = await L.verifyApproval(approval, { resolveFoundational, now });
        check(
            `${label} Foundational approval verifies (${approval.length} chars)`,
            v.ok && v.requestId === req.requestId && v.keyHash === req.keyHash,
            JSON.stringify(v).slice(0, 200)
        );
    }

    const approval = await L.createApproval(link, {
        foundationalKey: found256Key,
        foundationalCertDer: found256CertDer
    });
    const verify = (a, extra = {}) => L.verifyApproval(a, { resolveFoundational, now, ...extra });
    const attackerKeyFile = keyPair('attacker', ec256);
    const otherKh = fp(spkiOf(attackerKeyFile));
    check(
        'approval moved to another key is rejected',
        !(await verify(approval.replace(req.keyHash, otherKh))).ok
    );
    check(
        'changed request id is rejected',
        !(await verify(approval.replace(req.requestId, 'A'.repeat(22)))).ok
    );
    check(
        'extended expiry is rejected',
        !(await verify(approval.replace(/exp=(\d+)/, (m, e) => `exp=${Number(e) + 60}`))).ok
    );
    check(
        'changed device name is rejected',
        !(await verify(approval.replace('Rohans-iPhone', 'Evil-Laptop'))).ok
    );
    check(
        'unknown approver is rejected',
        !(await verify(approval, { resolveFoundational: () => null })).ok
    );
    check(
        'approver fingerprint swapped to another person is rejected',
        !(await verify(approval.replace(fp(found256CertDer), fp(foundRsaCertDer)))).ok
    );
    check(
        'approval used after the code expired is rejected',
        !(await verify(approval, { now: new Date(now.getTime() + 11 * 60e3) })).ok
    );
    check(
        'approval after the Foundational cert expired is rejected',
        !(await verify(approval, { now: new Date(now.getTime() + 40 * 864e5) })).ok
    );
    check('text after the signature is rejected', !(await verify(approval + '&x=1')).ok);

    console.log('4. New device sends its CSR; CA matches it');
    const v = await verify(approval);
    check(
        'matching CSR is accepted',
        (await L.matchCsrToApproval(csr('good', newKeyFile, req.requestId), v)).ok
    );
    const otherDeviceKeyFile = keyPair('other', ec256);
    check(
        'CSR for a different key is rejected',
        !(await L.matchCsrToApproval(csr('other', otherDeviceKeyFile, req.requestId), v)).ok
    );
    check(
        'CSR with the wrong request id is rejected',
        !(await L.matchCsrToApproval(csr('wrongid', newKeyFile, 'B'.repeat(22)), v)).ok
    );
    check(
        'CSR without a request id is rejected',
        !(await L.matchCsrToApproval(csr('noid', newKeyFile, null), v)).ok
    );
    const bad = csr('tamper', newKeyFile, req.requestId);
    bad[bad.length - 5] ^= 0x01;
    check(
        'CSR with a broken self-signature is rejected',
        !(await L.matchCsrToApproval(bad, v)).ok
    );

    const rsaNewKeyFile = keyPair('rsa-new', rsa);
    const rsaReq = await L.createLinkRequest({ spkiDer: spkiOf(rsaNewKeyFile), name: 'old-pc', now });
    const rsaApproval = await L.verifyApproval(
        await L.createApproval(L.parseLinkRequest(rsaReq.qr, { now }), {
            foundationalKey: foundRsaKey,
            foundationalCertDer: foundRsaCertDer
        }),
        { resolveFoundational, now }
    );
    check(
        'RSA device CSR is accepted',
        (await L.matchCsrToApproval(csr('rsa-good', rsaNewKeyFile, rsaReq.requestId), rsaApproval)).ok
    );
    check(
        'SHA-1 CSR is rejected',
        !(await L.matchCsrToApproval(
            csr('rsa-sha1', rsaNewKeyFile, rsaReq.requestId, 'sha1'),
            rsaApproval
        )).ok
    );
    check(
        'garbage CSR is rejected cleanly',
        !(await L.matchCsrToApproval(new Uint8Array([1, 2, 3]), v)).ok
    );

    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(modDir, { recursive: true, force: true });
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
