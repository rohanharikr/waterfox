#!/usr/bin/env node
/**
 * Test for deriveLobbyName() in browser-doorworks-lobbies.js, added
 * 2026-12-10 as part of the "Design the Lobby" placeholder (see that
 * function's header comment for the full story - this is a readable-label
 * derivation for a scoped confirmation-hint notice, not real Lobby design).
 *
 * Loose script, same convention as the other test-*.js files at this repo's
 * root: not part of any build, run by hand with plain Node
 * (`node test-doorworks-lobby-name.js`).
 *
 * Extracts the real function's source directly out of the privileged
 * chrome script via a simple regex rather than re-mirroring its logic by
 * hand, so this test actually exercises the shipped code, not a second copy
 * of it that could drift. browser-doorworks-lobbies.js itself can't be
 * loaded as-is in plain Node (it uses Gecko-only globals like Services,
 * gBrowser, ChromeUtils elsewhere in the file), so only the one
 * self-contained function is pulled out and evaluated - it only touches the
 * standard `URL` global, which Node provides natively.
 */

'use strict';

const fs = require('fs');
const path = require('path');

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

function loadDeriveLobbyName() {
    const src = fs.readFileSync(
        path.join(__dirname, 'browser/base/content/browser-doorworks-lobbies.js'),
        'utf8'
    );
    const match = src.match(/function deriveLobbyName\([\s\S]*?\n\}/);
    if (!match) {
        throw new Error('Could not find deriveLobbyName() in browser-doorworks-lobbies.js - did it move or get renamed?');
    }
    // eslint-disable-next-line no-new-func
    return new Function(`'use strict'; ${match[0]}; return deriveLobbyName;`)();
}

function main() {
    const deriveLobbyName = loadDeriveLobbyName();

    check(
        'ordinary path segment, hyphenated',
        deriveLobbyName('https://example.test/front-lobby#doorworks-entry'.replace('#doorworks-entry', '')) ===
            'front lobby (example.test)',
        `got: ${JSON.stringify(deriveLobbyName('https://example.test/front-lobby'))}`
    );
    check(
        'underscored segment and a file extension',
        deriveLobbyName('https://example.test/rooms/east_wing.html') === 'east wing (example.test)',
        `got: ${JSON.stringify(deriveLobbyName('https://example.test/rooms/east_wing.html'))}`
    );
    check(
        'root path with no segments falls back to the hostname alone',
        deriveLobbyName('https://example.test/') === 'example.test',
        `got: ${JSON.stringify(deriveLobbyName('https://example.test/'))}`
    );
    check(
        'no path at all falls back to the hostname alone',
        deriveLobbyName('https://example.test') === 'example.test',
        `got: ${JSON.stringify(deriveLobbyName('https://example.test'))}`
    );
    check(
        'not a URL at all never throws, returns the input unchanged',
        deriveLobbyName('not a url') === 'not a url',
        `got: ${JSON.stringify(deriveLobbyName('not a url'))}`
    );
    check(
        'trailing slash after a real segment still uses that segment',
        deriveLobbyName('https://example.test/front-lobby/') === 'front lobby (example.test)',
        `got: ${JSON.stringify(deriveLobbyName('https://example.test/front-lobby/'))}`
    );

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exitCode = fail ? 1 : 0;
}

main();
