#!/usr/bin/env node
/**
 * Test for browser/components/doorworks/content-scripts/doorworks-page-signature.js
 * (Contractor/Architect/Building-Inspector nested signature-chain
 * verification for AES page content - see that file's own header for the
 * spec gap it's resolving and the trust model it uses).
 *
 * Same convention as test-extension-trust.js: loose script, not part of
 * any build, real openssl/Node crypto fixtures, a real round trip through
 * both a hand-rolled clearsign builder (mirroring keeweb's
 * sign-envelope.js, since that module lives in a different repo and isn't
 * imported here) and the verifier module under test.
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
const tmp = fs.mkdtempSync(path.join(repoRoot, '.pagesig-test-'));
const ssl = args => execFileSync('openssl', args, { cwd: tmp, stdio: 'pipe' });
const p = f => path.join(tmp, f);

async function loadModule() {
    const src = path.join(repoRoot, 'browser/components/doorworks/content-scripts/doorworks-page-signature.js');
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
function selfCertShortLived(name, keyFile) {
    const cert = p(`${name}.pem`);
    ssl(['req', '-new', '-x509', '-key', keyFile, '-subj', `/CN=${name}`, '-out', cert, '-days', '1']);
    return fs.readFileSync(cert, 'utf8');
}

// --- a minimal HTML clearsign builder, mirroring keeweb's sign-envelope.js
// clearsign() for type='html' (block style, '<!--'/'-->'), just enough to
// build real fixtures for this test. Not exported from the module under
// test (that module only ever PARSES/VERIFIES, never signs - signing is a
// content-author/CMS-side concern) - duplicated here on purpose, same as
// the module itself duplicates DoorWorksExtensionTrust.sys.mjs's DER
// reader rather than importing it.
const MARK_SIGNED = '-----BEGIN OSMIO SIGNED MESSAGE-----';
const MARK_HASH = 'Hash: SHA256';
const MARK_SIG_BEGIN = '-----BEGIN OSMIO SIGNATURE-----';
const MARK_SIG_END = '-----END OSMIO SIGNATURE-----';

function wrap64(s) {
    const out = [];
    for (let i = 0; i < s.length; i += 64) {
        out.push(s.slice(i, i + 64));
    }
    return out;
}

function clearsignHtml(payload, signatureInfo) {
    const sigLines = wrap64(Buffer.from(JSON.stringify(signatureInfo)).toString('base64'));
    return [
        '<!--',
        MARK_SIGNED,
        MARK_HASH,
        '-->',
        payload,
        '<!--',
        MARK_SIG_BEGIN,
        ...sigLines,
        MARK_SIG_END,
        '-->'
    ].join('\n');
}

function signHtmlBlock(payload, keyFile, certPem) {
    const data = Buffer.from(payload.replace(/\r\n?/g, '\n'));
    const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
    const isEc = privateKey.asymmetricKeyType === 'ec';
    const opts = isEc ? { key: privateKey, dsaEncoding: 'ieee-p1363' } : privateKey;
    const signatureValue = crypto.sign('sha256', data, opts).toString('base64');
    return clearsignHtml(payload, { signatureValue, certificate: certPem });
}

async function main() {
    const mod = await loadModule();
    const { DoorWorksPageSignature } = mod;

    const contractorKey = keyPair('contractor', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const contractorCert = selfCert('contractor', contractorKey);
    const architectKey = keyPair('architect', ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-384']);
    const architectCert = selfCert('architect', architectKey);
    const inspectorKey = keyPair('inspector', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const inspectorCert = selfCert('inspector', inspectorKey);
    const untrustedKey = keyPair('untrusted', ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048']);
    const untrustedCert = selfCert('untrusted', untrustedKey);

    // Test-only trust list: real EmbeddedCertPems' Contractor slot is a
    // *different* real certificate (not this test's throwaway one), so
    // tests swap in their own trust list rather than relying on the
    // module's real embedded one.
    const testTrust = {
        Contractor: [contractorCert],
        Architect: [architectCert],
        BuildingInspector: [inspectorCert]
    };
    function withTestTrust(fn) {
        const real = DoorWorksPageSignature.TrustedCertsByRole;
        DoorWorksPageSignature.TrustedCertsByRole.Contractor = testTrust.Contractor;
        DoorWorksPageSignature.TrustedCertsByRole.Architect = testTrust.Architect;
        DoorWorksPageSignature.TrustedCertsByRole.BuildingInspector = testTrust.BuildingInspector;
        try {
            return fn();
        } finally {
            Object.assign(DoorWorksPageSignature.TrustedCertsByRole, real);
        }
    }

    console.log('doorworks-page-signature.js tests\n');

    // 1. Unsigned page -> { unsigned: true }, not ok:false.
    {
        const result = await DoorWorksPageSignature.verifyPageSignatureChain('<html><body>Hello</body></html>');
        check('a page with no signature block returns unsigned:true (not ok:false)', result.unsigned === true && result.ok === undefined);
    }

    // 2. A full, valid 3-deep chain (Contractor wraps Architect wraps
    // Building Inspector wraps the real page content).
    await withTestTrust(async () => {
        const realPage = '<html><body>Welcome to the Lobby</body></html>';
        const signedByInspector = signHtmlBlock(realPage, inspectorKey, inspectorCert);
        const signedByArchitect = signHtmlBlock(signedByInspector, architectKey, architectCert);
        const fullChain = signHtmlBlock(signedByArchitect, contractorKey, contractorCert);

        const result = await DoorWorksPageSignature.verifyPageSignatureChain(fullChain);
        check('a valid 3-deep Contractor/Architect/Inspector chain verifies ok:true', result.ok === true, JSON.stringify(result));
        check('ok result reports all three signer roles', result.ok && result.signers.Contractor && result.signers.Architect && result.signers.BuildingInspector);
        check('ok result unwraps all the way back to the real page content', result.ok && result.finalPayload === realPage, result.finalPayload);
    });

    // 3. Missing a required role (only Contractor signed, not nested).
    await withTestTrust(async () => {
        const realPage = '<html><body>Only one signer</body></html>';
        const contractorOnly = signHtmlBlock(realPage, contractorKey, contractorCert);
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(contractorOnly);
        check('missing Architect/Inspector is reported as ok:false with a clear error', result.ok === false && /Missing required signer/.test(result.error), result.error);
        check('partial-chain failure still reports the signer that DID verify', result.signers && result.signers.Contractor);
    });

    // 4. A signature from a certificate not in any trusted role list.
    await withTestTrust(async () => {
        const realPage = '<html><body>Signed by a stranger</body></html>';
        const untrustedSigned = signHtmlBlock(realPage, untrustedKey, untrustedCert);
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(untrustedSigned);
        check('a signature from an untrusted certificate is rejected', result.ok === false && /not one of the trusted/.test(result.error), result.error);
    });

    // 5. Tampered payload after signing (signature no longer matches).
    await withTestTrust(async () => {
        const realPage = '<html><body>Original content</body></html>';
        const signed = signHtmlBlock(realPage, contractorKey, contractorCert);
        const tampered = signed.replace('Original content', 'Tampered content!');
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(tampered);
        check('a tampered payload fails signature verification', result.ok === false && /does not verify/.test(result.error), result.error);
    });

    // 6. Expired certificate.
    await withTestTrust(async () => {
        const expiredCert = selfCertShortLived('contractor-expired', contractorKey);
        DoorWorksPageSignature.TrustedCertsByRole.Contractor = [expiredCert];
        const realPage = '<html><body>Expired signer</body></html>';
        const signed = signHtmlBlock(realPage, contractorKey, expiredCert);
        const farFuture = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(signed, { now: farFuture });
        check('a certificate outside its validity window is rejected', result.ok === false && /validity dates/.test(result.error), result.error);
        DoorWorksPageSignature.TrustedCertsByRole.Contractor = testTrust.Contractor;
    });

    // 7. The same role signing twice in one chain is refused, not silently accepted.
    await withTestTrust(async () => {
        const realPage = '<html><body>Double-signed</body></html>';
        const innerContractor = signHtmlBlock(realPage, contractorKey, contractorCert);
        const outerContractorAgain = signHtmlBlock(innerContractor, contractorKey, contractorCert);
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(outerContractorAgain);
        check('the same role signing twice in one chain is rejected, not double-counted', result.ok === false && /signed more than once/.test(result.error), result.error);
    });

    // 8. Malformed base64/JSON in the signature block.
    {
        const broken = ['<!--', MARK_SIGNED, MARK_HASH, '-->', 'body', '<!--', MARK_SIG_BEGIN, 'not-valid-base64!!!', MARK_SIG_END, '-->'].join('\n');
        const result = await DoorWorksPageSignature.verifyPageSignatureChain(broken);
        check('a malformed signature block is reported as ok:false, not thrown', result.ok === false && /Malformed/.test(result.error), result.error);
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
}

main().catch(e => {
    console.error('Test run crashed:', e);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
});
