#!/usr/bin/env node
/**
 * Interop test for the 2026-12-05 PQ (ML-DSA-65) door-link fix in
 * browser/components/doorworks/DoorWorksDoorLink.sys.mjs - see the
 * "pqsigvalue/pqkey (2026-12-05)" note at the top of that file and
 * browser/components/doorworks/thirdparty/noble-post-quantum/README.md.
 *
 * Loose script, same convention as the existing test-doorworks-lobbies.js
 * at this repo's root: not part of any build, run by hand with plain Node
 * (`node test-door-link-pq.js`, requires openssl and a checkout of the
 * keeweb repo as a sibling directory, same as this repo's own path layout
 * in this session - adjust KEEWEB_REPO below if that's not the case).
 *
 * What this actually proves: a door link produced by keeweb's own, real
 * scripts/sign-door-link.js --pq-key (the signing side, already shipped -
 * see docs/certificate-vault-auth.md §21 in the keeweb repo) verifies
 * correctly against this repo's independently-vendored ML-DSA-65
 * implementation (thirdparty/noble-post-quantum/) - a real cross-repo
 * interop check, not a same-repo round-trip that could hide a shared bug.
 *
 * What this does NOT prove (see the README in thirdparty/noble-post-quantum/
 * for why, and don't let a clean run here be read as more than this):
 * whether Gecko's own privileged ESM loader resolves these vendored
 * .sys.mjs files' relative imports of each other the same way plain Node's
 * loader does. This script imports DoorWorksDoorLink.sys.mjs directly via a
 * file:// URL in plain Node, which is NOT Gecko's module loader - it is a
 * genuine and separate thing that still needs checking in a real browser
 * build before this change can be trusted end to end.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const repoRoot = __dirname;
const keewebRepo = path.join(repoRoot, '..', 'keeweb');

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
async function rejectsLike(name, resultPromise, re) {
    const result = await resultPromise;
    check(
        name,
        result.ok === false && re.test(result.error || ''),
        `got: ${JSON.stringify(result)}`
    );
}

if (!fs.existsSync(path.join(keewebRepo, 'scripts', 'sign-door-link.js'))) {
    console.log(
        `SKIP: expected a sibling keeweb checkout at ${keewebRepo} ` +
            '(this script signs real test links with the real keeweb signing scripts, ' +
            "doesn't hand-roll its own crypto fixtures)"
    );
    process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(repoRoot, '.doorlink-pq-test-'));
const ossl = args => execFileSync('openssl', args, { cwd: tmp, stdio: 'pipe' });
const p = f => path.join(tmp, f);
const readText = f => fs.readFileSync(path.join(tmp, f), 'utf8');

async function main() {
    console.log('Setting up a throwaway test certificate');
    ossl([
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
        '-nodes', '-keyout', 'building.key', '-out', 'building.pem',
        '-days', '30', '-subj', '/CN=Test Building Owner'
    ]);

    console.log('Generating a real ML-DSA-65 keypair (keeweb scripts/gen-pq-keypair.js)');
    execFileSync(
        process.execPath,
        [path.join(keewebRepo, 'scripts/gen-pq-keypair.js'), '--out', p('building-pq')],
        { stdio: 'pipe' }
    );
    const pqPublicKeyB64 = readText('building-pq.pq.pub').trim();
    const pqPublicKey = Buffer.from(pqPublicKeyB64, 'base64');

    console.log('Signing a real hybrid door link (keeweb scripts/sign-door-link.js --pq-key)');
    const link = execFileSync(
        process.execPath,
        [
            path.join(keewebRepo, 'scripts/sign-door-link.js'),
            '--key', p('building.key'),
            '--cert', p('building.pem'),
            '--door', 'https://doors.test.invalid/indoors',
            '--idqa', '24140100',
            '--policy', 'test-policy-1',
            '--pq-key', p('building-pq.pq.key')
        ],
        { stdio: 'pipe' }
    )
        .toString('utf8')
        .trim();
    check('signing script produced a link', link.startsWith('https://doors.test.invalid/indoors'));
    check('link carries pqsigvalue and pqkey', /&pqsigvalue=.+&pqkey=/.test(link));

    const certPem = readText('building.pem');
    const certFingerprint = crypto
        .createHash('sha256')
        .update(
            Buffer.from(
                certPem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''),
                'base64'
            )
        )
        .digest('base64url');
    const pqFingerprint = crypto.createHash('sha256').update(pqPublicKey).digest('base64url');

    console.log('Loading the real Waterfox DoorWorksDoorLink.sys.mjs (not a mirror/reimplementation)');
    const { DoorWorksDoorLink } = await import(
        pathToFileURL(
            path.join(repoRoot, 'browser/components/doorworks/DoorWorksDoorLink.sys.mjs')
        ).href
    );

    const resolveCertificate = fp => (fp === certFingerprint ? certPem : null);
    const resolvePqKey = fp => (fp === pqFingerprint ? pqPublicKey : null);

    console.log('Hybrid verification (the real fix)');
    const ok = await DoorWorksDoorLink.evaluateDoorLink(link, {
        resolveCertificate,
        resolvePqKey,
        requireSigned: true,
        allowedHttpsHosts: ['doors.test.invalid']
    });
    check('a real hybrid-signed link, produced by keeweb, verifies here', ok.ok === true, JSON.stringify(ok));
    check('pqVerified is true for a link with a verifying PQ signature', ok.pqVerified === true);
    check('idqa parsed correctly', ok.idqa.join('') === '24140100');

    console.log('Regressions: classical-only (no PQ) still works exactly as before this fix');
    const classicalOnlyLink = execFileSync(
        process.execPath,
        [
            path.join(keewebRepo, 'scripts/sign-door-link.js'),
            '--key', p('building.key'),
            '--cert', p('building.pem'),
            '--door', 'https://doors.test.invalid/indoors',
            '--idqa', '24140100',
            '--policy', 'test-policy-1'
        ],
        { stdio: 'pipe' }
    )
        .toString('utf8')
        .trim();
    const okClassical = await DoorWorksDoorLink.evaluateDoorLink(classicalOnlyLink, {
        resolveCertificate,
        resolvePqKey,
        requireSigned: true,
        allowedHttpsHosts: ['doors.test.invalid']
    });
    check('a classical-only link still verifies', okClassical.ok === true, JSON.stringify(okClassical));
    check('pqVerified is false when the link carried no PQ signature', okClassical.pqVerified === false);

    console.log('Negative cases');
    const tamperedPq = link.replace(/&pqsigvalue=[^&]+/, m => m.slice(0, -4) + 'abcd');
    await rejectsLike(
        'a tampered pqsigvalue is rejected, not silently downgraded to classical-only',
        DoorWorksDoorLink.evaluateDoorLink(tamperedPq, {
            resolveCertificate,
            resolvePqKey,
            requireSigned: true,
            allowedHttpsHosts: ['doors.test.invalid']
        }),
        /post-quantum/
    );

    await rejectsLike(
        'an unresolvable pqkey (no trusted PQ key configured) is rejected',
        DoorWorksDoorLink.evaluateDoorLink(link, {
            resolveCertificate,
            resolvePqKey: () => null,
            requireSigned: true,
            allowedHttpsHosts: ['doors.test.invalid']
        }),
        /unknown post-quantum key/
    );

    const pqkeyWithoutPqsigvalue = link.replace(/&pqsigvalue=[^&]+/, '');
    await rejectsLike(
        'pqkey present without pqsigvalue is rejected at the parse stage',
        DoorWorksDoorLink.evaluateDoorLink(pqkeyWithoutPqsigvalue, {
            resolveCertificate,
            resolvePqKey,
            requireSigned: true,
            allowedHttpsHosts: ['doors.test.invalid']
        }),
        /pqsigvalue and pqkey must both be present/
    );

    const pqParamsNotLast = link.replace('&pqsigvalue=', '&extra=1&pqsigvalue=');
    await rejectsLike(
        'a parameter squeezed between cert and pqsigvalue is rejected',
        DoorWorksDoorLink.evaluateDoorLink(pqParamsNotLast, {
            resolveCertificate,
            resolvePqKey,
            requireSigned: true,
            allowedHttpsHosts: ['doors.test.invalid']
        }),
        /Unexpected parameter after the signature|Signature parameters must end the link/
    );

    const pqParamsSwapped = link.replace(
        /&pqsigvalue=([^&]+)&pqkey=([^&]+)$/,
        '&pqkey=$2&pqsigvalue=$1'
    );
    check('precondition: the swap above actually changed the link', pqParamsSwapped !== link);
    await rejectsLike(
        'pqkey before pqsigvalue (wrong order) is rejected',
        DoorWorksDoorLink.evaluateDoorLink(pqParamsSwapped, {
            resolveCertificate,
            resolvePqKey,
            requireSigned: true,
            allowedHttpsHosts: ['doors.test.invalid']
        }),
        /Signature parameters must end the link|repeats/
    );

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
