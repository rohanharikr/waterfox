/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks Lobbies demo UI (2026-11-05): a minimal, intentionally
// unpolished panel over the DoorWorksLobbies.sys.mjs backend
// (browser/components/doorworks/DoorWorksLobbies.sys.mjs), built to make
// the Lobbies concept clickable for a demo without waiting on the real
// vertical-tab-styled sidebar or real door-link pages. Loaded as a plain
// global script via global-scripts.js, same pattern as
// browser-doorworks.js - see that file's header comment for why (no
// jar.mn/moz.build component needed for a plain script, only for
// resource://-style modules like the .sys.mjs backend this imports).
//
// var, not const, for the same loadSubScript-scoping reason as
// DoorWorksUI in browser-doorworks.js.
//
// doorworks:// real door-link entry (2026-11-14, revised): Kevin signed off
// on doorworks:// as the real scheme for Door/InDoor-space links
// (2026-11-12 email - "I don't see any reason to not use doorworks:// for
// the app link... Feel free to tweak this as needed to fit requirements"),
// per the v06 spec's own placeholder usage ("InDoor spaces are at a URL
// like: doorworks://382.208.892.630/indoors").
//
// First attempt (same day) registered doorworks:// as a real Gecko
// nsIProtocolHandler (via the runtime Services.io.registerProtocolHandler
// API - see git history for that version if it's ever worth revisiting)
// that transparently substituted an https: channel for the doorworks:
// request. That hit a real bug: the substituted channel's content loaded
// fine over the network (confirmed https://example.com on its own loads
// instantly), but the tab's loading state never cleared - even after
// explicitly setting channel.originalURI, which is the standard fix for
// this class of problem. This points at deeper Gecko redirect/loadInfo
// machinery (nsIChannelEventSink timing, docShell URI tracking) that
// can't be reliably debugged without being able to compile and step
// through Gecko directly, which isn't possible outside Rohan's own build.
//
// This version sidesteps the whole class of problem: rather than asking
// Gecko's networking layer to resolve doorworks: as a scheme at all, Door
// pages (the Lobby/Corridor/room pages DoorWorks itself renders, per the
// spec - not arbitrary third-party sites) write their Door links as
// ordinary https:// URLs with a "#doorworks-entry" fragment marker, e.g.
// <a href="https://host/path#doorworks-entry">. That's a completely
// standard link Gecko already knows how to load with zero new plumbing -
// no protocol registration, no channel substitution, no actor files. The
// marker is just a convention this file and its author-facing pages agree
// on; onDoorworksLocationChange below (wired into the same kind of
// addTabsProgressListener the breadcrumb trail already uses successfully)
// watches for it, strips it before displaying/storing the URL, and treats
// a hit as "the visitor walked through a Door" - same addOrPromoteOther
// call site navigateTo() below already uses for a Lobbies-panel click.
//
// Trade-off versus a real doorworks: scheme, noted honestly: this only
// works for pages DoorWorks itself is rendering and that follow the
// fragment-marker convention - it's not a true OS-level "any app can hand
// Waterfox a doorworks: link" registration (that was already out of scope
// for this pass; see the OS-level protocol registration note on task #75).
//
// Toolbar panel vs. sidebar tool (2026-11-15 decision): both
// #doorworks-lobbies-panel here and the sidebar-lobbies.mjs tool now read
// from the same DoorWorksLobbies.sys.mjs backend, so they're genuinely
// redundant. Keeping both for now rather than retiring either: the
// sidebar tool only shows up with sidebar.revamp/verticalTabs on, and
// this toolbar panel is the one that's been demoed and tested the most
// so far - not worth risking either path until the sidebar tool has had
// more real use. Revisit once it has.
// mTLS/client-certificate authentication (the spec's "Credentials Issued?"
// piece, 2026-12-10 update): a tested decision *primitive* now exists
// (decideMtlsAccess() in DoorWorksDoorLink.sys.mjs, gated behind the
// devMtlsRequiredHosts()/devClientCertPresented() dev prefs below) - but
// nothing real feeds it yet. There is still no door-link wire-format signal
// for "this Door requires mTLS", and still no privileged-JS way to read
// whether a TLS client cert was actually presented for a connection; real
// enforcement would also mean overriding the already-registered
// nsIClientAuthDialogService component. See decideMtlsAccess()'s own header
// comment for the full story. These are still ordinary https links in
// practice - the primitive just decides correctly once something tells it
// what's required and what was presented.
const DOORWORKS_ENTRY_MARKER = '#doorworks-entry';

// "Design the Lobby" (2026-12-10) - no spec, email, or mockup anywhere in
// either repo says what entering a Lobby should look/feel like; before this,
// a successful 'lobby' decision did nothing but silently add the raw URL to
// the sidebar list (via addOrPromoteOther(url, title) - that function has
// always taken a title param, the call site below just never passed
// anything better than the URL again). This is an honest, scoped
// placeholder, not real visual design: a transient confirmation hint (the
// same ConfirmationHint.show() mechanism already used for "Saved to
// bookmarks") naming the Door, anchored on the existing Lobbies toolbar
// button, plus a slightly more readable bookmark title than the bare URL.
// Worth a real conversation with Kevin about what a Lobby should actually
// look like once entered - this only stops the experience from being
// completely silent.
function deriveLobbyName(urlString) {
    try {
        const url = new URL(urlString);
        const segments = url.pathname.split('/').filter(Boolean);
        const last = segments.length ? segments[segments.length - 1] : '';
        const readable = last
            .replace(/[-_]+/g, ' ')
            .replace(/\.[a-zA-Z0-9]+$/, '')
            .trim();
        return readable ? `${readable} (${url.hostname})` : url.hostname;
    } catch (e) {
        return urlString;
    }
}

// CORRECTION (2026-12-11): the real v08 spec, read for the first time today,
// says room names come from the page's <title></title> tag, not the URL -
// deriveLobbyName() above was built without that spec in hand and is wrong
// per spec now that it's been seen. Kept as-is (unchanged, same tests still
// pass) and demoted to a fallback for a Door page with no title yet - see
// browser-doorworks-breadcrumbs.js's roomNameFromTitle() for the identical
// title-first/URL-fallback pattern and its own honest caveat about late
// titles, which applies equally here.
function resolveLobbyName(browser, urlString) {
    const title = browser && browser.contentTitle;
    return title && title.trim() ? title.trim() : deriveLobbyName(urlString);
}

// Real signature/IDQA checking (2026-11-30): the query string before the
// marker is the actual door link in Kevin's finalized format (Nov 27/30
// emails) - doorworks://host/path?sigpolicyid=..&sigalg=..&digestalg=..
// &nonce=..&idqa=24140100&sigvalue=..&cert=..[&ocsp=..] - so the #marker
// is only ever a client-side "treat this https load as a Door" signal
// (per Kevin's own confirmation that a # never reaches the web server);
// the signed parameters always live in the query string, same shape on
// either scheme (see DoorWorksDoorLink.sys.mjs's allowed Schemes).
//
// Two things a full implementation needs that this doesn't have a real
// answer for yet, because Kevin hasn't said where they come from:
//  - resolveDevTrustedCertificate(): the real plan (his Nov 19/21 emails)
//    is DoorWorks fetches and caches the building owner's certificate
//    from Osmio once, by fingerprint. There's no Osmio cert-fetch
//    endpoint wired up yet, so this reads a dev-only pref instead - a
//    JSON array of { cert: base64url-fingerprint, pem: cert PEM },
//    meant only for testing signed links against locally-made test
//    certs until the real fetch exists.
//  - devPersonIdqa(): the open question from Rohan's Nov 23 email
//    ("Where should DoorWorks get the device's own IDQA scores: from
//    the Number Plate certificate, from Vital Records, or somewhere
//    else?") is still unanswered as of the Nov 30 thread. Reads a dev
//    pref (an 8-digit idqa string, or empty meaning "no ID Pair on this
//    device") as a placeholder for whatever that answer turns out to be.
//
// Because of that, requireSigned is left false for now: this device
// can verify a signed link if a trusted test cert happens to be
// configured, but an unsigned door page (today's only kind, since no
// building issues real signed links yet) still reaches the Lobby rather
// than being refused outright. Revisit once a real building can sign.
//
// BUG FOUND 2026-12-04, during an unrelated exploratory review: the
// paragraph above describes behavior this file did not actually have.
// DoorWorksDoorLink.parseDoorLink() takes an `allowedHttpsHosts` option
// (default `[]`) and, for every https-scheme link (which is all of
// them - the doorworks: scheme was abandoned, see this file's top
// header), rejects it with "Door links over https must be on our
// domain" unless its hostname is in that list. onDoorworksLocationChange
// below was never passing `allowedHttpsHosts` through at all, so that
// check always ran against an empty list and every single https door
// link - signed or unsigned, real test page or not - was rejected
// before any of the signed/unsigned/IDQA logic this comment describes
// ever ran. Confirmed directly against the real, shared door-link.js
// logic (app/scripts/comp/app/door-link.js in the KeeWeb repo - this
// file's own header says DoorWorksDoorLink.sys.mjs is an unchanged port
// of parseDoorLink() from there): a bare `https://example.com/anything`
// with no `allowedHttpsHosts` option returns
// `{ ok: false, error: "Door links over https must be on our domain" }`
// every time, regardless of requireSigned or personIdqa. So the one
// concrete, already-"demoed and tested" path this file exists for -
// an unsigned test door page reaching the Lobby - could never actually
// have worked; it would have failed silently (console.error only, no
// user-visible notice) however it was being tested, unless whatever
// test setup reached the backend some other way (e.g. seedCurrentPage()
// below, which bypasses evaluateDoorLink entirely).
//
// Fixed by adding a dev pref for the host allowlist, exactly the same
// pattern as devTrustedCerts/devPersonIdqa below: a JSON array of
// hostnames, read fresh on every door-link evaluation, defaulting to
// empty (so today's "no door link ever succeeds" is still the safe
// default until a developer explicitly configures test hosts, rather
// than this fix silently widening what's trusted). This does NOT
// answer the real production question - which hosts actually get to
// claim "I'm a DoorWorks Lobby/Corridor/room page" - any more than
// devTrustedCerts answers where production certificates come from;
// that's still Kevin's Osmio-cert-fetch plan (this file's own note
// above) to resolve, not something to guess at here.
function resolveDevTrustedCertificate(fingerprint) {
    try {
        const raw = Services.prefs.getStringPref('browser.doorworks.devTrustedCerts', '[]');
        const certs = JSON.parse(raw);
        const match = certs.find(c => c.cert === fingerprint);
        return match ? match.pem : null;
    } catch (e) {
        return null;
    }
}

// resolvePqKey() dev stand-in (2026-12-05), same role and same honest
// caveat as resolveDevTrustedCertificate() above: the real plan is still
// Kevin's Osmio-fetch-by-fingerprint design, just for a raw ML-DSA-65
// public key instead of a certificate (there's no certificate wrapper for
// these - see DoorWorksDoorLink.sys.mjs's header and keeweb's pq-sign.js
// for why). Until that fetch exists, this reads a dev-only pref: a JSON
// array of { pqkey: base64url SHA-256 fingerprint, publicKey: base64url raw
// ML-DSA-65 public key (1952 bytes) }. Defaults to empty, same
// safe-by-default reasoning as devAllowedHttpsHosts: a PQ-signed door link
// simply gets rejected ("signed by an unknown post-quantum key") until a
// developer explicitly configures a trusted test key, rather than this
// silently widening what's trusted.
function resolveDevTrustedPqKey(fingerprint) {
    try {
        const raw = Services.prefs.getStringPref('browser.doorworks.devTrustedPqKeys', '[]');
        const keys = JSON.parse(raw);
        const match = keys.find(k => k.pqkey === fingerprint);
        if (!match) {
            return null;
        }
        const b64 = match.publicKey.replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
    } catch (e) {
        return null;
    }
}

function devAllowedHttpsHosts() {
    try {
        const raw = Services.prefs.getStringPref('browser.doorworks.devAllowedHttpsHosts', '[]');
        const hosts = JSON.parse(raw);
        return Array.isArray(hosts) ? hosts.filter(h => typeof h === 'string') : [];
    } catch (e) {
        return [];
    }
}

function devPersonIdqa() {
    const raw = Services.prefs.getStringPref('browser.doorworks.devPersonIdqa', '');
    if (!/^\d{8}$/.test(raw)) {
        return null; // no ID Pair on this (dev) device yet -> evaluateDoorLink's "enroll" path
    }
    return raw.split('').map(Number);
}

// "Credentials Issued?" (2026-12-10) - see DoorWorksDoorLink.sys.mjs's
// decideMtlsAccess() header for the two real blockers this doesn't solve
// (no defined door-link signal for "requires mTLS", no real way from here
// to read whether a TLS client cert was actually presented for this
// connection). Both dev prefs below are placeholders for those, same
// fail-open-when-unconfigured posture as devAllowedHttpsHosts/
// devPersonIdqa: an unconfigured Door is never held to a requirement
// nothing asked for, and this device is assumed to have presented
// nothing until a developer says otherwise.
function devMtlsRequiredHosts() {
    try {
        const raw = Services.prefs.getStringPref('browser.doorworks.devMtlsRequiredHosts', '[]');
        const hosts = JSON.parse(raw);
        return Array.isArray(hosts) ? hosts.filter(h => typeof h === 'string') : [];
    } catch (e) {
        return [];
    }
}

function devClientCertPresented() {
    return Services.prefs.getBoolPref('browser.doorworks.devClientCertPresented', false);
}

// Stand-in for the real enroll/upgrade UI (not built yet - see task list):
// tells the person what's missing rather than silently entering the
// Lobby, since silently proceeding on an enroll/upgrade decision would
// be wrong, but blocks nothing - this is a notice, not a gate.
function notifyAccessDecision(action, detail) {
    const message =
        action === 'enroll'
            ? "This Door needs an ID Pair that isn't installed on this device yet. Enrollment isn't built into DoorWorks yet, so this is a placeholder notice."
            : action === 'credentials-required'
            ? 'This Door requires a credential (mTLS) this device has not presented. Real mTLS enforcement isn\'t built into DoorWorks yet, so this is a placeholder notice.'
            : `This Door needs a higher IDQA than this device has (${detail || 'see shortfalls'}). The upgrade procedure isn't built into DoorWorks yet, so this is a placeholder notice.`;
    try {
        Services.prompt.alert(window, 'DoorWorks', message);
    } catch (e) {
        // best-effort only
    }
}

async function onDoorworksLocationChange(browser, uri) {
    if (browser !== gBrowser.selectedBrowser) {
        return;
    }
    if (!uri.spec.endsWith(DOORWORKS_ENTRY_MARKER)) {
        return;
    }
    const strippedSpec = uri.spec.slice(0, -DOORWORKS_ENTRY_MARKER.length);

    const { DoorWorksDoorLink } = ChromeUtils.importESModule(
        'moz-src:///browser/components/doorworks/DoorWorksDoorLink.sys.mjs'
    );
    // "Credentials Issued?" (2026-12-10) - see decideMtlsAccess()'s header in
    // DoorWorksDoorLink.sys.mjs for why both of these are caller-supplied dev
    // placeholders, not a real mTLS signal or a real client-cert read.
    let doorHost = null;
    try {
        doorHost = new URL(strippedSpec).hostname;
    } catch (e) {
        // Leave doorHost null - devMtlsRequiredHosts().includes(null) is
        // false, so an unparseable spec just means "not required", same
        // fail-open posture as everywhere else here.
    }

    let result;
    try {
        result = await DoorWorksDoorLink.evaluateDoorLink(strippedSpec, {
            resolveCertificate: resolveDevTrustedCertificate,
            resolvePqKey: resolveDevTrustedPqKey,
            personIdqa: devPersonIdqa(),
            requireSigned: false,
            // See the BUG FOUND 2026-12-04 note above resolveDevTrustedCertificate:
            // without this, every https door link was rejected unconditionally.
            allowedHttpsHosts: devAllowedHttpsHosts(),
            mtlsRequired: doorHost !== null && devMtlsRequiredHosts().includes(doorHost),
            clientCertPresented: devClientCertPresented()
        });
    } catch (e) {
        console.error(`DoorWorks: door-link evaluation threw: ${e}`);
        return;
    }

    if (!result.ok) {
        console.error(`DoorWorks: rejected door link (${result.error}): ${strippedSpec}`);
        return;
    }

    if (result.action !== 'lobby') {
        notifyAccessDecision(
            result.action,
            result.shortfalls && result.shortfalls.length
                ? result.shortfalls.map(s => `IDQA ${s.idqa}: needs ${s.required}, have ${s.have}`).join('; ')
                : null
        );
        return;
    }

    const lobbyName = resolveLobbyName(browser, strippedSpec);

    DoorWorksLobbiesUI.getModule()
        .then(lobbies => lobbies.addOrPromoteOther(strippedSpec, lobbyName))
        .then(() => DoorWorksLobbiesUI.render())
        .catch(() => {});

    // See deriveLobbyName's header comment above - a scoped placeholder for
    // the real, undesigned "what does entering a Lobby feel like" question,
    // not a finished entry experience. Silently does nothing if the button
    // isn't in the toolbar (e.g. customized away) rather than erroring.
    const anchor = document.getElementById('doorworks-lobbies-button');
    if (anchor && typeof ConfirmationHint !== 'undefined') {
        try {
            ConfirmationHint.show(anchor, 'confirmation-hint-doorworks-lobby-entered', {
                l10nArgs: { lobbyName },
                hideCheckmark: true
            });
        } catch (e) {
            // Non-fatal - the sidebar list above is still updated either way.
        }
    }
}

var DoorWorksLobbiesUI = {
    _module: null,

    async getModule() {
        if (!this._module) {
            ({ DoorWorksLobbies: this._module } = ChromeUtils.importESModule(
                'moz-src:///browser/components/doorworks/DoorWorksLobbies.sys.mjs'
            ));
        }
        return this._module;
    },

    // Clears and refills the two list vboxes from the real backend data.
    // Called every time the panel opens, so it's always showing current
    // state - no caching, no diffing, this is demo code, not a
    // performance-sensitive hot path.
    async render() {
        const lobbies = await this.getModule();
        const pinnedList = document.getElementById('doorworks-lobbies-pinned-list');
        const otherList = document.getElementById('doorworks-lobbies-other-list');
        if (!pinnedList || !otherList) {
            return;
        }

        const [pinned, other] = await Promise.all([lobbies.listPinned(), lobbies.listOther()]);

        this._renderList(pinnedList, pinned, {
            emptyText: 'No pinned lobbies yet',
            actionLabel: 'Unpin',
            action: guid => lobbies.unpin(guid)
        });
        this._renderList(otherList, other, {
            emptyText: 'No lobbies yet',
            actionLabel: 'Pin',
            action: guid => lobbies.pin(guid)
        });
    },

    _renderList(container, entries, { emptyText, actionLabel, action }) {
        while (container.firstChild) {
            container.firstChild.remove();
        }

        if (!entries.length) {
            const empty = document.createXULElement('label');
            empty.setAttribute('value', emptyText);
            empty.style.opacity = '0.6';
            empty.style.paddingInlineStart = '8px';
            container.appendChild(empty);
            return;
        }

        for (const entry of entries) {
            const row = document.createXULElement('hbox');
            row.setAttribute('align', 'center');

            const navigateButton = document.createXULElement('toolbarbutton');
            navigateButton.setAttribute('class', 'subviewbutton');
            navigateButton.setAttribute('label', entry.title);
            navigateButton.setAttribute('flex', '1');
            navigateButton.setAttribute('crop', 'end');
            navigateButton.addEventListener('command', () => this.navigateTo(entry));

            const actionButton = document.createXULElement('toolbarbutton');
            actionButton.setAttribute('class', 'subviewbutton');
            actionButton.setAttribute('label', actionLabel);
            actionButton.addEventListener('command', async () => {
                await action(entry.guid);
                this.render();
            });

            row.appendChild(navigateButton);
            row.appendChild(actionButton);
            container.appendChild(row);
        }
    },

    // Navigates the active tab's current browser in place to the
    // lobby's URL - this is what "one active lobby, navigated in place,
    // not a real multi-tab stack" means in practice. If the entry came
    // from Other Lobbies, promote it back to the top (a revisit);
    // pinned entries don't move.
    async navigateTo(entry) {
        gBrowser.selectedBrowser.fixupAndLoadURIString(entry.url, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
        });
        const lobbies = await this.getModule();
        await lobbies.addOrPromoteOther(entry.url, entry.title);
        this.render();
    },

    // Demo/dev convenience only (see panel markup comment) - adds the
    // current page as a new Other Lobby, standing in for a real
    // door-link click until those exist.
    async seedCurrentPage() {
        const lobbies = await this.getModule();
        const browser = gBrowser.selectedBrowser;
        await lobbies.addOrPromoteOther(browser.currentURI.spec, browser.contentTitle || browser.currentURI.spec);
        this.render();
    },

    init() {
        const wire = () => {
            const panel = document.getElementById('doorworks-lobbies-panel');
            const button = document.getElementById('doorworks-lobbies-button');
            const seedButton = document.getElementById('doorworks-lobbies-seed-current-page');
            if (!panel || !button) {
                return;
            }
            button.addEventListener('command', () => {
                panel.openPopup(button, 'bottomright topright');
            });
            panel.addEventListener('popupshowing', () => this.render());
            if (seedButton) {
                seedButton.addEventListener('command', () => this.seedCurrentPage());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wire, { once: true });
        } else {
            wire();
        }

        // Real door-link entry (#doorworks-entry marker, see this file's
        // header comment) - kept as its own deferred step, separate from
        // wire() above, because it touches gBrowser directly. wire() runs
        // on DOMContentLoaded, which is safe for plain DOM lookups
        // (confirmed fine for the panel/button elements above and for the
        // Dashboard/Lobbies toolbar buttons in browser-doorworks.js), but
        // NOT safe for gBrowser itself - DoorWorksBreadcrumbs in
        // browser-doorworks-breadcrumbs.js already hit this exact bug:
        // this script's own DOMContentLoaded listener (registered early,
        // during global-scripts.js's <head> parse) fires BEFORE
        // browser-main.js's gBrowserInit.onDOMContentLoaded handler - the
        // one that actually adds gBrowser to the window's global scope -
        // regardless of which target (document/window) is used, because
        // same-event listeners fire in registration order. "load" fires
        // strictly after DOMContentLoaded has fully finished, so gBrowser
        // is guaranteed to exist by then. The breadcrumb-trail-element
        // check is the same "are we actually in browser.xhtml, not the
        // Library window or macOS's menu-bar-only hidden window" guard
        // DoorWorksBreadcrumbs uses, reused here rather than invented
        // fresh, since this file loads into those other windows too.
        const wireDoorworksEntryListener = () => {
            if (!document.getElementById('doorworks-breadcrumb-trail')) {
                return;
            }
            gBrowser.addTabsProgressListener({
                onLocationChange: (browser, webProgress, request, uri, flags) => {
                    if (!webProgress.isTopLevel) {
                        return;
                    }
                    onDoorworksLocationChange(browser, uri);
                }
            });
        };
        if (document.getElementById('doorworks-breadcrumb-trail') && typeof gBrowser !== 'undefined' && gBrowser) {
            wireDoorworksEntryListener();
        } else {
            window.addEventListener('load', wireDoorworksEntryListener, { once: true });
        }
    }
};

DoorWorksLobbiesUI.init();
