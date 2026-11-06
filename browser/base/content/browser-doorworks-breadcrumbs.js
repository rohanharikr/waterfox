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

    // Extracts a room name from a URL the way Kevin described: last path
    // segment, URL-decoded, extension stripped, case preserved. Returns
    // null for URLs with no meaningful filename (e.g. a bare directory
    // URL, about: pages, etc.) so callers can skip those rather than
    // adding a confusing empty/garbage trail entry.
    roomNameFromURL(urlString) {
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

    onLocationChange(browser, _progress, _request, uri) {
        if (browser !== gBrowser.selectedBrowser) {
            return;
        }
        const roomName = this.roomNameFromURL(uri.spec);
        if (roomName) {
            this.recordVisit(roomName, uri.spec);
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
