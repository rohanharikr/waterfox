/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks breadcrumb trail (2026-11-05), per Kevin's algorithm from the
// "DoorWorks App and Roadster Browser" thread:
//
//   - Room name = the URL-decoded filename (last path segment, extension
//     stripped), case preserved. E.g. "Team%20Standup.html" -> "Team Standup".
//   - The trail grows by one entry per navigation.
//   - Revisiting a room already in the trail truncates the trail back to
//     (and including) that entry, rather than appending a duplicate. This
//     is the whole mechanism - there's no special-casing for non-room
//     waypoints like elevators: an elevator page just gets its own trail
//     entry like anything else, and going lobby4 -> elevator -> lobby9 ->
//     elevator -> lobby4 correctly collapses back down to just "lobby4"
//     because lobby4 already existed earlier in the trail.
//
// This listens to real navigation on the selected tab (via
// addTabsProgressListener's onLocationChange) rather than hooking only
// DoorWorksLobbiesUI.navigateTo, deliberately - a real door-link clicked
// from an ordinary web page, or a user following a link from inside a
// "lobby" page, should extend the trail too, not just the demo's
// Lobbies-panel navigation.
//
// var, not const - same loadSubScript-scoping reason as DoorWorksUI and
// DoorWorksLobbiesUI in the sibling browser-doorworks*.js files.
var DoorWorksBreadcrumbs = {
    // One trail per browser window, reset on restart - not persisted.
    // Kevin's description was about within-session navigation (the
    // elevator-hopping example), not about surviving a restart.
    _trail: [],

    // CORRECTION (2026-12-11): the v08 spec (p.3) is explicit that this was
    // wrong - "The name of each room will be taken from the <title></title>
    // html tag in the HTML... The content of each breadcrumb will be the
    // same as what might display in a tab." That's browser.contentTitle,
    // not anything derived from the URL. The URL-derived heuristic below is
    // kept only as roomNameFromURLFallback(), used when a page has no title
    // yet (contentTitle is still empty at the moment onLocationChange
    // fires, which is common - titles often arrive after the initial
    // navigation event, not before it).
    //
    // Known gap, flagged rather than silently accepted: an untitled page
    // whose title arrives late gets its trail entry's *display* corrected
    // in place once TabAttrModified("label") fires (see wire() below), but
    // the entry was still recorded (and de-duped against) under the
    // fallback URL-derived name at the moment of navigation. If a page's
    // real title happens to match an earlier trail entry's name, the
    // loop-collapse described in this file's top header won't retroactively
    // apply - it only runs at record time. Revisit if that turns out to
    // matter in practice; for the "elevator" example in the spec, the
    // rooms are pages Kevin controls, so this is unlikely to bite there.
    roomNameFromTitle(browser) {
        const title = browser && browser.contentTitle;
        return title && title.trim() ? title.trim() : null;
    },

    // Extracts a room name from a URL the way this file used to do it
    // unconditionally (last path segment, URL-decoded, extension stripped,
    // case preserved). Returns null for URLs with no meaningful filename
    // (e.g. a bare directory URL, about: pages, etc.) so callers can skip
    // those rather than adding a confusing empty/garbage trail entry. Now
    // only a fallback for untitled pages - see roomNameFromTitle's header.
    roomNameFromURLFallback(urlString) {
        let uri;
        try {
            uri = Services.io.newURI(urlString);
        } catch (e) {
            return null;
        }
        if (!uri.filePath || uri.filePath === '/') {
            return null;
        }
        const segments = uri.filePath.split('/').filter(Boolean);
        if (!segments.length) {
            return null;
        }
        const lastSegment = segments[segments.length - 1];
        let decoded;
        try {
            decoded = decodeURIComponent(lastSegment);
        } catch (e) {
            decoded = lastSegment;
        }
        // Strip a trailing extension (e.g. ".html") if there is one -
        // "Team Standup.html" -> "Team Standup". Leaves names with no
        // extension (or a dot-leading hidden-file-style name) alone.
        const dotIndex = decoded.lastIndexOf('.');
        if (dotIndex > 0) {
            decoded = decoded.slice(0, dotIndex);
        }
        return decoded || null;
    },

    // Core dedup-by-truncation rule: if roomName is already in the trail,
    // slice back to (and including) that entry; otherwise append.
    recordVisit(roomName, url) {
        const existingIndex = this._trail.findIndex(entry => entry.name === roomName);
        if (existingIndex !== -1) {
            this._trail = this._trail.slice(0, existingIndex + 1);
        } else {
            this._trail.push({ name: roomName, url });
        }
        this.render();
    },

    // Cosmetic-only correction for a title that wasn't ready yet when
    // recordVisit() ran (see roomNameFromTitle's header comment for why
    // this doesn't redo the dedup-by-truncation decision). Only touches the
    // trail's last entry, and only if it's still for the same url - if the
    // visitor has already navigated on by the time the real title arrives,
    // leave history alone rather than rewriting an earlier stop.
    correctLastEntryName(url, title) {
        const last = this._trail[this._trail.length - 1];
        if (last && last.url === url && last.name !== title) {
            last.name = title;
            this.render();
        }
    },

    render() {
        const container = document.getElementById('doorworks-breadcrumb-trail');
        if (!container) {
            return;
        }
        while (container.firstChild) {
            container.firstChild.remove();
        }
        this._trail.forEach((entry, index) => {
            if (index > 0) {
                const separator = document.createXULElement('label');
                separator.setAttribute('value', '›'); // "›"
                separator.style.opacity = '0.5';
                separator.style.margin = '0 4px';
                container.appendChild(separator);
            }
            const label = document.createXULElement('label');
            label.setAttribute('value', entry.name);
            if (index === this._trail.length - 1) {
                label.style.fontWeight = '600';
            } else {
                label.style.opacity = '0.75';
            }
            container.appendChild(label);
        });
    },

    // BUG FOUND 2026-12-11, from a real build: a new window/Lobby's very
    // first onLocationChange - fired for whatever page the tab starts on
    // before the person ever navigates anywhere themselves (about:blank,
    // about:newtab, the built-in start page, etc.) - was being recorded as
    // a real trail entry. roomNameFromTitle(browser) reads
    // browsingContext.currentWindowGlobal.documentTitle (confirmed in
    // toolkit/content/widgets/browser-custom-element.mjs's contentTitle
    // getter) - the real, already-loaded document's actual <title>, not a
    // placeholder - so whatever internal page loads first contributes its
    // own real title as a bogus "room". Concretely this surfaced as a
    // breadcrumb entry reading "153.6" (this build's own version number,
    // per browser/config/version.txt/version_display.txt) ahead of the
    // real "home" room, because whatever page the tab opened on first had
    // that as its document title - not something a person ever visited.
    //
    // Per spec (this file's top header and the v08 spec itself), rooms are
    // real web content reached via door links - always http(s) today (the
    // doorworks: scheme was abandoned, see DoorWorksLobbies.sys.mjs's
    // header). Internal browser pages (about:, chrome:, etc.) were never
    // meant to be rooms at all, so the fix is a scheme guard here rather
    // than trying to special-case version-looking strings or any other
    // symptom of the same underlying page.
    onLocationChange(browser, _progress, _request, uri) {
        if (browser !== gBrowser.selectedBrowser) {
            return;
        }
        if (uri.scheme !== 'http' && uri.scheme !== 'https') {
            return;
        }
        // Per spec: title first, URL-derived heuristic only as a fallback
        // for a page with no title (yet) - see roomNameFromTitle's header.
        const roomName = this.roomNameFromTitle(browser) || this.roomNameFromURLFallback(uri.spec);
        if (roomName) {
            this.recordVisit(roomName, uri.spec);
        }
    },

    // Late-title correction (see correctLastEntryName's header) - fires on
    // every tab attribute change, not just title, so this bails out fast
    // for anything else via the attrName check.
    onTabAttrModified(event) {
        if (event.detail && event.detail.changed && !event.detail.changed.includes('label')) {
            return;
        }
        const tab = event.target;
        const browser = tab && tab.linkedBrowser;
        if (!browser || browser !== gBrowser.selectedBrowser) {
            return;
        }
        const title = this.roomNameFromTitle(browser);
        if (title) {
            this.correctLastEntryName(browser.currentURI.spec, title);
        }
    },

    init() {
        const wire = () => {
            // global-scripts.js (which loads this file) isn't exclusive
            // to the main browser window - places.xhtml (the
            // Library/bookmarks window) and macWindow.inc.xhtml (macOS's
            // menu-bar-only hidden window, which macOS apps keep around
            // so the menu bar still works with no visible windows open)
            // both load it too, and neither has a gBrowser/tabbrowser at
            // all. The breadcrumb container element only exists in
            // browser.xhtml, so checking for it here - now that the body
            // has actually parsed, unlike at init() time below, which
            // runs during head-script execution before body exists - is
            // a reliable way to skip entirely in every other window
            // without ever touching gBrowser there. Checking this inside
            // wire() rather than at the top of init() is deliberate: an
            // init()-time check would see a still-empty body and always
            // return early, even in the real browser window.
            if (!document.getElementById('doorworks-breadcrumb-trail')) {
                return;
            }
            gBrowser.addTabsProgressListener({
                onLocationChange: (browser, webProgress, request, uri, flags) => {
                    if (!webProgress.isTopLevel) {
                        return;
                    }
                    this.onLocationChange(browser, webProgress, request, uri);
                }
            });
            // Late-title correction (see onTabAttrModified's header) -
            // tabContainer is the standard place this event is observed
            // from elsewhere in this tree (see tab-hover-preview.mjs).
            gBrowser.tabContainer.addEventListener('TabAttrModified', event =>
                this.onTabAttrModified(event)
            );
            this.render();
        };
        // Wait for "load", not "DOMContentLoaded" - and it's not a
        // document-vs-window question, it's registration order. This
        // script loads via global-scripts.js's <script> tag, which runs
        // BEFORE browser-main.js's <script> tag even loads (see
        // browser.xhtml) - and it's browser-main.js that registers
        // gBrowserInit.onDOMContentLoaded (the handler that actually adds
        // gBrowser to the global scope, per browser-init.js's comment
        // "This adds gBrowser to the global scope"). Listeners for the
        // same event fire in registration order, so this script's own
        // DOMContentLoaded listener - registered earlier, during
        // global-scripts.js's load - always fires BEFORE gBrowserInit's,
        // on window or document, no matter which target is used. That
        // was the first fix attempt's bug (document->window alone wasn't
        // enough).
        //
        // "load" sidesteps the ordering question entirely: it always
        // fires strictly after DOMContentLoaded has fully finished (per
        // the HTML/XUL load model), so gBrowser is guaranteed to already
        // exist by the time this runs IN THE MAIN BROWSER WINDOW,
        // regardless of which script registered which listener first.
        // (It still fires in the other windows too, just harmlessly,
        // since wire() now bails out immediately there via the element
        // check above before ever touching gBrowser.)
        if (document.getElementById('doorworks-breadcrumb-trail') && typeof gBrowser !== 'undefined' && gBrowser) {
            wire();
        } else {
            window.addEventListener('load', wire, { once: true });
        }
    }
};

DoorWorksBreadcrumbs.init();
