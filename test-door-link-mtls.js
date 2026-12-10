#!/usr/bin/env node
/**
 * Test for the 2026-12-10 "Check and Enforce mTLS" dev-pref placeholder -
 * see decideMtlsAccess()'s header comment in
 * browser/components/doorworks/DoorWorksDoorLink.sys.mjs for the full story
 * (two real blockers this does NOT solve: no door-link wire-format signal
 * for "requires mTLS", and no privileged-JS way to read whether a TLS
 * client cert was actually presented for a connection). This only proves
 * the decision-logic primitive itself behaves as designed when a caller
 * supplies both booleans - it is not an end-to-end mTLS enforcement test,
 * because there is no real enforcement yet to test end to end.
 *
 * Unlike test-door-link-pq.js, this needs no sibling keeweb checkout and no
 * cryptographic signing: decideMtlsAccess() and the evaluateDoorLink() gate
 * built on it are pure decision functions over caller-supplied booleans, no
 * crypto or cross-repo interop involved.
 *
 * Loose script, same convention as test-door-link-pq.js: not part of any
 * build, run by hand with plain Node (`node test-door-link-mtls.js`).
 */

'use strict';

const path = require('path');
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

async function main() {
    const repoRoot = __dirname;
    const { DoorWorksDoorLink } = await import(
        pathToFileURL(
            path.join(repoRoot, 'browser/components/doorworks/DoorWorksDoorLink.sys.mjs')
        ).href
    );
    const { decideMtlsAccess, evaluateDoorLink } = DoorWorksDoorLink;

    console.log('decideMtlsAccess() directly');
    check(
        'not required -> ok, regardless of clientCertPresented',
        decideMtlsAccess({ required: false, clientCertPresented: false }).ok === true
    );
    check(
        'not required, cert present anyway -> still ok',
        decideMtlsAccess({ required: false, clientCertPresented: true }).ok === true
    );
    check(
        'required and presented -> ok',
        decideMtlsAccess({ required: true, clientCertPresented: true }).ok === true
    );
    {
        const r = decideMtlsAccess({ required: true, clientCertPresented: false });
        check(
            'required and absent -> not ok, action credentials-required',
            r.ok === false && r.action === 'credentials-required',
            `got: ${JSON.stringify(r)}`
        );
    }
    check(
        'undefined/missing required never throws, treated as not required',
        decideMtlsAccess({}).ok === true
    );

    console.log('evaluateDoorLink() gate, end to end (unsigned links, requireSigned: false)');

    const idqaZeros = Array(DoorWorksDoorLink.IdqaCount).fill(0);
    const link = `doorworks://example.test/lobby?idqa=${idqaZeros.join('')}`;

    {
        // Not required at all: falls through unaffected to the existing
        // IDQA decision (no personIdqa supplied -> 'enroll', same as before
        // this change existed).
        const r = await evaluateDoorLink(link, { requireSigned: false });
        check(
            'mtlsRequired unset -> falls through to ordinary IDQA decision',
            r.ok === true && r.action === 'enroll',
            `got: ${JSON.stringify(r)}`
        );
    }
    {
        // Required and presented: also falls through to the ordinary IDQA
        // decision, this time with a personIdqa that clears every minimum.
        const personIdqa = idqaZeros.slice();
        const r = await evaluateDoorLink(link, {
            requireSigned: false,
            mtlsRequired: true,
            clientCertPresented: true,
            personIdqa,
        });
        check(
            'mtlsRequired true, clientCertPresented true -> falls through to IDQA (lobby)',
            r.ok === true && r.action === 'lobby',
            `got: ${JSON.stringify(r)}`
        );
    }
    {
        // Required and absent: short-circuits before IDQA is ever evaluated
        // - proved by *not* supplying personIdqa at all, which would
        // otherwise force 'enroll' rather than 'credentials-required'.
        const r = await evaluateDoorLink(link, {
            requireSigned: false,
            mtlsRequired: true,
            clientCertPresented: false,
        });
        check(
            'mtlsRequired true, clientCertPresented false -> credentials-required, before IDQA',
            r.ok === true && r.action === 'credentials-required' && Array.isArray(r.shortfalls) && r.shortfalls.length === 0,
            `got: ${JSON.stringify(r)}`
        );
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exitCode = fail ? 1 : 0;
}

main().catch(e => {
    console.error(e);
    process.exitCode = 1;
});
