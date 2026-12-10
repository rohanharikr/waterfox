#!/usr/bin/env node
/**
 * Writes and signs extension-manifest.json for a DoorWorks-bundled browser
 * extension package, checked at (a time and call site not yet decided - see
 * browser/components/doorworks/DoorWorksExtensionTrust.sys.mjs's header) by
 * DoorWorksExtensionTrust.verifyExtensionManifest(). Mirrors keeweb's own
 * scripts/sign-update-manifest.js field-for-field and flag-for-flag, since
 * both channels embed the same Contractor/Architect code-signing
 * certificates and the same "signature + validity dates, no bare keys"
 * design (Kevin, 2026-12-01).
 *
 *   node scripts/sign-extension-manifest.js \
 *       --key <private key PEM> --cert <your certificate PEM> \
 *       --id <extension id> --package <path to .xpi> \
 *       [--version 1.0.0] [--date 2026-12-10] \
 *       [--out extension-manifest.json] [--merge extension-manifest.json]
 *
 * Version defaults to the package's manifest.json if the .xpi can be read
 * as a zip with a "version" field there is skipped here (no zip-reading
 * dependency pulled in for a one-off signer script) - pass --version
 * explicitly. The signature is recorded under the SHA-256 fingerprint of
 * --cert. The certificate must be one DoorWorksExtensionTrust embeds
 * (EmbeddedCertPems below), or the script refuses to write. --merge adds
 * this signer to an existing manifest (same content) so two signers can
 * both sign, same as the keeweb script's --merge.
 *
 * Keys on hardware (YubiKey) will plug in here once available; for now
 * --key is a PEM file kept offline, same caveat as the keeweb script.
 * OCSP is NOT checked by this script, same as the keeweb one - and, unlike
 * the keeweb side, is not yet checked by the verifier either (see the
 * .sys.mjs header for why that's a deliberate, flagged gap here).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const repoRoot = path.join(__dirname, '..');

// Same real, currently-valid Contractor certificate keeweb's own
// update-cert-contractor.pem embeds (app/resources/update-cert-contractor.pem
// in the keeweb repo) - the one real, already-trusted code-signing
// certificate in the whole project as of 2026-12-10. The Architect slot
// has no real certificate yet (keeweb's update-cert-architect.pem is still
// a placeholder), so there is only one entry here for now; add the
// Architect certificate's PEM here once Martin/Kevin issue one, exactly as
// keeweb's app/resources/update-cert-architect.pem will be filled in.
const EmbeddedCertPems = [
    fs.readFileSync(path.join(repoRoot, 'browser/components/doorworks/update-cert-contractor.pem'), 'utf8')
];

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i += 2) {
        if (!argv[i].startsWith('--')) {
            throw new Error(`Unexpected argument: ${argv[i]}`);
        }
        args[argv[i].slice(2)] = argv[i + 1];
    }
    return args;
}

async function loadExtensionTrustModule() {
    const src = path.join(
        repoRoot,
        'browser/components/doorworks/DoorWorksExtensionTrust.sys.mjs'
    );
    return import(pathToFileURL(src).href);
}

function certDerFromPem(pem) {
    return Buffer.from(
        pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''),
        'base64'
    );
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.key || !args.cert || !args.id || (!args.package && !args.merge)) {
        throw new Error('--key, --cert, --id and --package (or --merge) are required');
    }
    const { DoorWorksExtensionTrust: mod } = await loadExtensionTrustModule();

    const certPem = fs.readFileSync(args.cert, 'utf8');
    const certDer = certDerFromPem(certPem);
    const signer = crypto.createHash('sha256').update(certDer).digest('hex');

    const trusted = EmbeddedCertPems.some(
        (pem) => crypto.createHash('sha256').update(certDerFromPem(pem)).digest('hex') === signer
    );
    if (!trusted) {
        throw new Error(
            'This certificate is not one DoorWorksExtensionTrust embeds; refusing to write'
        );
    }

    let manifest;
    let assetName;
    if (args.merge) {
        manifest = JSON.parse(fs.readFileSync(args.merge, 'utf8'));
        assetName = Object.keys(manifest.assets)[0];
    } else {
        assetName = path.basename(args.package);
        const data = fs.readFileSync(args.package);
        manifest = {
            id: args.id,
            version: args.version || '0.0.0',
            date: args.date || new Date().toISOString().slice(0, 10),
            assets: { [assetName]: crypto.createHash('sha256').update(data).digest('hex') }
        };
    }
    const out = path.resolve(args.out || args.merge || 'extension-manifest.json');

    const input = Buffer.from(mod.extensionManifestSigningInput(manifest));
    const privateKey = crypto.createPrivateKey(fs.readFileSync(args.key));
    const publicKey = crypto.createPublicKey(certPem);
    if (
        !crypto
            .createPublicKey(privateKey)
            .export({ type: 'spki', format: 'der' })
            .equals(publicKey.export({ type: 'spki', format: 'der' }))
    ) {
        throw new Error('--key is not the private key of --cert');
    }

    // WebCrypto's ECDSA verify expects raw r||s ("ieee-p1363"), not Node's
    // default DER encoding - the verifier here is DoorWorksExtensionTrust's
    // crypto.subtle.verify(), not Node's crypto.verify(), unlike keeweb's
    // sign-update-manifest.js which signs for a Node-side verifier and so
    // never needs this option. RSA has no such distinction.
    const isEc = privateKey.asymmetricKeyType === 'ec';
    const signOpts = isEc ? { dsaEncoding: 'ieee-p1363' } : undefined;
    const value = crypto.sign('sha256', input, signOpts ? { key: privateKey, ...signOpts } : privateKey)
        .toString('base64');
    const verifyOk = crypto.verify(
        'sha256',
        input,
        signOpts ? { key: publicKey, ...signOpts } : publicKey,
        Buffer.from(value, 'base64')
    );
    if (!verifyOk) {
        throw new Error('Signature did not verify with the certificate; refusing to write');
    }
    manifest.signatures = (manifest.signatures || []).filter((s) => s.signer !== signer);
    manifest.signatures.push({ signer, value });

    const problem = mod.validateExtensionManifest(manifest);
    if (problem) {
        throw new Error(problem);
    }
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
    console.log(
        `Signed ${manifest.id}@${manifest.version} as ${signer.slice(0, 12)}` +
            ` (asset: ${assetName}, ${manifest.signatures.length} signature(s)) -> ${out}`
    );
}

main().catch((e) => {
    console.error('ERROR: ' + (e.message || e));
    process.exit(1);
});
