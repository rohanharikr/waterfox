#!/usr/bin/env node
/**
 * Test for browser/components/doorworks/DoorWorksExtensionTrust.sys.mjs
 * (certificate + signature + validity-date verification for a signed
 * DoorWorks-bundled-extension manifest - see that file's own header for
 * what this does and does NOT check yet, namely no OCSP).
 *
 * Loose script, same convention as test-device-link.js at this repo's
 * root: not part of any build, run by hand with plain Node
 * (`node test-extension-trust.js`). Builds real fixtures with openssl and
 * Node's crypto, and signs with Node's crypto.sign() the same way
 * scripts/sign-extension-manifest.js does (including 'ieee-p1363' for EC,
 * to match what crypto.subtle.verify() expects on the other side) rather
 * than mocking a signature, so this is a real round trip through both the
 * signer script's crypto logic and the verifier module.
 *
 * DoorWorksExtensionTrust.sys.mjs has no moz-src:/// imports of its own
 * (unlike DoorWorksDeviceLink.sys.mjs), so it loads directly into Node
 * with no specifier rewriting - Node has had atob/btoa and a global
 * crypto.subtle (Web Crypto API) available for years now.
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
const tmp = fs.mkdtempSync(path.join(repoRoot, '.exttrust-test-'));
const ssl = (args) => execFileSync('openssl', args, { cwd: tmp, stdio: 'pipe' });
const p = (f) => path.join(tmp, f);

async function loadModule() {
    const src = path.join(repoRoot, 'browser/components/doorworks/DoorWorksExtensionTrust.sys.mjs');
    return import(pathToFileURL(src).href);
}

function keyPair(name, args) {
    const key = p(`${name}.key`);
    ssl(['genpkey', ...args, '-out', key]);
    return key;
}
function selfCert(name, keyFile, days = 60) {
    const cert = p(`${name}.pem`);
    ssl(['req', '-new', '-x509', '-key', keyFile, '-subj', `/CN=${name}`, '-out', cert, '-days', String(days)]);
    return fs.readFileSync(cert, 'utf8');
}
// This openssl (3.0.2) build's `req` subcommand has no -not_before/
// -not_after (those only exist on `openssl ca`, which needs a full CA
// database/config to drive) - so rather than fight the local openssl
// version to mint an already-expired certificate, this generates an
// ordinary short-lived one (-days 1, valid now) and the "expired
// certificate" test instead passes a `now` far enough in the future to
// this module's own `now` parameter. That's the same code path
// (`at < cert.notBefore || at > cert.notAfter`) a real expired
// certificate would hit - the only difference is which side of the
// fixture moves.
function selfCertShortLived(name, keyFile) {
    const cert = p(`${name}.pem`);
    ssl(['req', '-new', '-x509', '-key', keyFile, '-subj', `/CN=${name}`, '-out', cert, '-days', '1']);
    return fs.readFileSync(cert, 'utf8');
}

function signManifest(mod, manifest, keyFile, certPem) {
    const input = Buffer.from(mod.extensionManifestSigningInput(manifest));
    const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
    const isEc = privateKey.asymmetricKeyType === 'ec';
    const opts = isEc ? { key: privateKey, dsaEncoding: 'ieee-p1363' } : privateKey;
    const value = crypto.sign('sha256', input, opts).toString('base64');
    const certDer = Buffer.from(
        certPem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''),
        'base64'
    );
    const signer = crypto.createHash('sha256').update(certDer).digest('hex');
    return { signer, value };
}

async function main() {
    const mod = (await loadModule()).DoorWorksExtensionTrust;

    const rsaKey = keyPair('contractor-rsa', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const rsaCert = selfCert('contractor-rsa', rsaKey);
    const ecKey = keyPair('architect-ec', ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-384']);
    const ecCert = selfCert('architect-ec', ecKey);
    const expiredKey = keyPair('expired', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const expiredCert = selfCertShortLived('expired', expiredKey);
    const untrustedKey = keyPair('untrusted', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const untrustedCert = selfCert('untrusted', untrustedKey);

    const packageBytes = crypto.randomBytes(4096);
    const packageDigest = crypto.createHash('sha256').update(packageBytes).digest('hex');
    const baseManifest = () => ({
        id: 'doorworks@waterfox.net',
        version: '1.0.0',
        date: '2026-12-10',
        assets: { 'doorworks.xpi': packageDigest }
    });

    console.log('1. Manifest shape validation');
    check('valid manifest passes validateExtensionManifest', mod.validateExtensionManifest({
        ...baseManifest(),
        signatures: [{ signer: 'a'.repeat(64), value: 'AAAA' }]
    }) === null);
    check('missing id is rejected', typeof mod.validateExtensionManifest({
        ...baseManifest(), id: undefined, signatures: [{ signer: 'a'.repeat(64), value: 'AAAA' }]
    }) === 'string');
    check('bad version is rejected', typeof mod.validateExtensionManifest({
        ...baseManifest(), version: 'v1', signatures: [{ signer: 'a'.repeat(64), value: 'AAAA' }]
    }) === 'string');
    check('bad asset digest is rejected', typeof mod.validateExtensionManifest({
        ...baseManifest(), assets: { 'x.xpi': 'not-hex' }, signatures: [{ signer: 'a'.repeat(64), value: 'AAAA' }]
    }) === 'string');
    check('no signatures is rejected', typeof mod.validateExtensionManifest({
        ...baseManifest(), signatures: []
    }) === 'string');

    console.log('2. RSA-signed manifest verifies against the right certificate');
    {
        const manifest = baseManifest();
        manifest.signatures = [signManifest(mod, manifest, rsaKey, rsaCert)];
        const result = await mod.verifyExtensionManifest({ manifest, certPems: [rsaCert] });
        check('RSA signature verifies, one signer returned', result.signers.length === 1, JSON.stringify(result));
    }

    console.log('3. EC (P-384)-signed manifest verifies');
    {
        const manifest = baseManifest();
        manifest.signatures = [signManifest(mod, manifest, ecKey, ecCert)];
        const result = await mod.verifyExtensionManifest({ manifest, certPems: [ecCert] });
        check('EC signature verifies, one signer returned', result.signers.length === 1, JSON.stringify(result));
    }

    console.log('4. Rejections');
    {
        const manifest = baseManifest();
        manifest.signatures = [signManifest(mod, manifest, rsaKey, rsaCert)];
        let threw = false;
        try {
            await mod.verifyExtensionManifest({ manifest, certPems: [untrustedCert] });
        } catch (e) {
            threw = true;
        }
        check('manifest signed by an untrusted certificate is rejected', threw);
    }
    {
        const manifest = baseManifest();
        manifest.signatures = [signManifest(mod, manifest, expiredKey, expiredCert)];
        let threw = false;
        let msg = '';
        const farFuture = new Date(Date.now() + 10 * 864e5); // well past the 1-day cert
        try {
            await mod.verifyExtensionManifest({ manifest, certPems: [expiredCert], now: farFuture });
        } catch (e) {
            threw = true;
            msg = e.message;
        }
        check('certificate outside its validity window is rejected', threw && /validity dates/.test(msg), msg);
    }
    {
        const manifest = baseManifest();
        manifest.signatures = [signManifest(mod, manifest, rsaKey, rsaCert)];
        manifest.version = '1.0.1'; // tamper after signing
        let threw = false;
        try {
            await mod.verifyExtensionManifest({ manifest, certPems: [rsaCert] });
        } catch (e) {
            threw = true;
        }
        check('manifest field changed after signing is rejected', threw);
    }
    {
        const manifest = baseManifest();
        const sig = signManifest(mod, manifest, rsaKey, rsaCert);
        sig.value = sig.value.slice(0, -4) + 'AAAA';
        manifest.signatures = [sig];
        let threw = false;
        try {
            await mod.verifyExtensionManifest({ manifest, certPems: [rsaCert] });
        } catch (e) {
            threw = true;
        }
        check('corrupted signature bytes are rejected', threw);
    }

    console.log('5. required: N (future "both must sign" shape)');
    {
        const manifest = baseManifest();
        manifest.signatures = [
            signManifest(mod, manifest, rsaKey, rsaCert),
            signManifest(mod, manifest, ecKey, ecCert)
        ];
        const result = await mod.verifyExtensionManifest({
            manifest, certPems: [rsaCert, ecCert], required: 2
        });
        check('two valid signers satisfy required: 2', result.signers.length === 2, JSON.stringify(result));

        let threw = false;
        try {
            await mod.verifyExtensionManifest({ manifest, certPems: [rsaCert, ecCert], required: 3 });
        } catch (e) {
            threw = true;
        }
        check('required: 3 with only two signers fails', threw);
    }

    console.log('6. Package digest check (separate from signature verification)');
    {
        const manifest = baseManifest();
        await mod.verifyExtensionPackageDigest(manifest, 'doorworks.xpi', packageBytes);
        check('matching package bytes pass the digest check', true);
        let threw = false;
        try {
            await mod.verifyExtensionPackageDigest(manifest, 'doorworks.xpi', Buffer.from('tampered'));
        } catch (e) {
            threw = true;
        }
        check('tampered package bytes fail the digest check', threw);
        threw = false;
        try {
            await mod.verifyExtensionPackageDigest(manifest, 'missing.xpi', packageBytes);
        } catch (e) {
            threw = true;
        }
        check('unknown asset name fails the digest check', threw);
    }

    console.log('7. certFingerprint matches the signer field the signer script would write');
    {
        const fp = await mod.certFingerprint(rsaCert);
        const expected = crypto
            .createHash('sha256')
            .update(
                Buffer.from(
                    rsaCert.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''),
                    'base64'
                )
            )
            .digest('hex');
        check('certFingerprint(pem) === sha256(cert DER) hex', fp === expected);
    }

    console.log('8. The real embedded Contractor certificate parses');
    {
        const embedded = mod.EmbeddedCertPems[0];
        const cert = mod.parseCertificate(embedded);
        check(
            'embedded Contractor certificate is currently within its validity window',
            new Date() >= cert.notBefore && new Date() <= cert.notAfter,
            `${cert.notBefore.toISOString()} .. ${cert.notAfter.toISOString()}`
        );
    }

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
