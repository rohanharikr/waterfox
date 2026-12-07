# Vendored: noble ML-DSA-65 (for DoorWorks door-link post-quantum verification)

## What this is

A pure-JS, dependency-free (no native/WASM build step) ML-DSA-65 (FIPS 204,
a.k.a. CRYSTALS-Dilithium) signature **verification** implementation, vendored
from three npm packages by Paul Miller (paulmillr.com), all MIT-licensed:

| File(s)                                                                          | From                        | Version |
| --------------------------------------------------------------------------------- | ---------------------------- | ------- |
| `ml-dsa.sys.mjs`, `pq-crystals.sys.mjs`, `pq-utils.sys.mjs`                       | `@noble/post-quantum`        | 0.7.1   |
| `curves-utils.sys.mjs`, `curves-fft.sys.mjs`, `curves-modular.sys.mjs`           | `@noble/curves`               | 2.4.0   |
| `hashes-sha3.sys.mjs`, `hashes-utils.sys.mjs`, `hashes-u64.sys.mjs`              | `@noble/hashes`               | 2.4.0   |

`LICENSE.noble` is the exact upstream MIT license text (identical across all
three packages - same author, same license boilerplate).

## Why this is vendored instead of used some other way

The keeweb/DoorWorks repo (where the door-link format and its classical and
hybrid ML-DSA-65 signing were designed - see `app/scripts/comp/app/door-link.js`
and `app/scripts/comp/app/pq-sign.js`) uses the exact same npm packages
directly as an `npm install`-able dependency, because that app runs on Node
inside Electron. This directory does not have that option: NSS (checked
directly - `security/nss/lib/util/ml_dsat.h` already defines real,
correct ML-DSA-65 key/signature sizes, 1952/3309 bytes, matching the JS
implementation exactly) has ML-DSA support at the C/PKCS#11 layer, but it is
not exposed to privileged JS anywhere in this tree (confirmed: no ML-DSA
references anywhere under `dom/crypto`, and WebCrypto's `crypto.subtle` does
not recognize an "ML-DSA" algorithm name here). Exposing NSS's native ML-DSA
to `.sys.mjs` code would mean adding a new XPCOM/WebIDL binding - a real,
separate, much larger undertaking, not something to bundle into a door-link
verification fix. So, same reasoning pq-sign.js's own header gives for why
keeweb uses a pure-JS library instead of a platform API: go with the portable
pure-JS implementation now, revisit if/when Gecko exposes ML-DSA to JS
directly.

## What was changed from upstream, and what was not

**Not changed:** all actual logic - the ML-DSA/Dilithium math, the Keccak/
SHA-3 implementation, the modular arithmetic, the FFT/NTT core. Every file's
line count matches its upstream source exactly (verified directly:
`ml-dsa.sys.mjs` is 746 lines, matching `@noble/post-quantum/ml-dsa.js`
746 lines in `node_modules`, and so on for all 9 files).

**Changed, mechanically, nothing else:**
1. File extension `.js` -> `.sys.mjs`, because every existing privileged
   `.sys.mjs` module in this tree that imports a sibling file imports another
   `.sys.mjs` file specifically (checked directly - every precedent found
   under `browser/components/**/*.sys.mjs` follows this, none import a plain
   `.js`/`.mjs` sibling). Whether Gecko's privileged ESM loader in fact
   *requires* this extension for every file in the import graph, vs. merely
   using it as a convention, was not separately confirmed - there is no way
   to build/run this Firefox tree from the sandbox this port was written in.
   If a real build load-fails on this, that is the first thing to check.
2. Import specifiers rewritten from either bare npm package names
   (`@noble/curves/utils.js`) or nested relative paths (`../utils.js`,
   `./_crystals.js`) to flat relative siblings in this one directory
   (`./curves-utils.sys.mjs`, `./pq-crystals.sys.mjs`), since all 9 files now
   live side by side rather than in their original nested package layout.
   Every rewritten import was checked by hand against the exact upstream
   import line (see the port's own working notes / commit message for the
   full before/after list) - nothing else on each changed line was touched.
3. This README, `LICENSE.noble`, and a short provenance banner prepended to
   the top of each file (pinned versions, original path, "re-vendor, don't
   hand-edit"). Everything below each banner is unmodified upstream source.

## How this was verified

The crypto logic itself - not just the file-level mechanics above - was
checked by running the actual vendored files under plain Node (copied to a
temp `.mjs` extension, same established convention this project already uses
for ESM test scripts - see keeweb's `scripts/test-update-manifest.js`), and
confirming a real door link signed by keeweb's own
`scripts/sign-door-link.js --pq-key ...` verifies correctly against these
vendored files, and that a tampered signature is correctly rejected. See
`test-door-link-pq.js` (repo root, loose test script, not part of any build)
for the exact test run and its output.

**What was NOT verified, and needs a real Firefox/Waterfox build to check:**
whether Gecko's privileged ESM module loader actually resolves these 9
`.sys.mjs` files' relative imports of each other the way plain Node does.
This sandbox has no way to build or run this browser. Before this lands in a
real build, load `DoorWorksDoorLink.sys.mjs` (which imports `ml-dsa.sys.mjs`
from this directory) in an actual running Waterfox/Firefox and confirm it
loads without a module-resolution error - that is real, not assumed, risk in
this port, and it should be called out as such rather than quietly treated
as done.

## Updating

To pick up a new upstream version: re-run the same copy-then-rewrite steps
against the new `node_modules/@noble/*` version (keeweb's own `package.json`
pins the version keeweb itself uses - keep both in sync, since interop
between the two repos' signing/verifying code is the entire point of this
vendor directory existing), re-run `test-door-link-pq.js`, and update the
pinned-version banner on every file plus the table at the top of this file.
