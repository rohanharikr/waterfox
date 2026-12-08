/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks: runtime toggle between the default Waterfox UX and the
// DoorWorks-revised one (see waterfox/browser/app/profile/06-doorworks.js
// for the prefs this flips, and the "doorworks-toggle-ui" Tools-menu item
// in browser-menubar.inc.xhtml that calls DoorWorksUI.toggle()).
//
// Kept as a plain global script (loaded via global-scripts.js, same as
// browser-sets.js) rather than a resource:// module, so this doesn't need
// any new jar.mn/moz.build component registration - lower risk of a build
// break we can't see coming, since nobody on this project can compile-test
// a mozilla-central change outside Rohan's own machine. Loaded into every
// browser window's global scope, same as the other browser-*.js files.
//
// UPDATE (superseding the 2026-10-29 status note below): the toggle has
// since been built against and exercised in a running Waterfox - the two
// commits right after this file's original one (fixing the CSP-blocked
// inline oncommand, then DoorWorksUI being unreachable from it) got the
// Tools-menu item actually working, and everything built on top of it
// since (Lobbies sidebar gating, Dashboard panel, the credential badge)
// depends on DoorWorksUI.enabled() returning a real answer. The Tools-menu
// placement is still where the toggle lives - it was never moved to a
// toolbar button or Settings, so that part of the original note is now
// just how this ended up shipping, not an open placeholder.
//
// Status (2026-10-29, historical - mechanism only as first written):
// written and reasoned through against the existing 06-doorworks.js
// prefs, not yet built or exercised against a running Waterfox. The
// Tools-menu placement is a placeholder: Kevin's actual v2 mock-up (the
// still-broken NextCloud link) may call for this to live somewhere else
// entirely (a toolbar button, a Settings toggle, etc.) - this just gets a
// working mechanism in place now, so the prefs plumbing is ready
// regardless of where the control ends up.

// var, not const: this file is loaded via Services.scriptloader.loadSubScript
// (see global-scripts.js), and a top-level const/let in a sub-script is
// scoped to that loadSubScript call only - it does NOT become a property of
// the target object (the window's global scope here), so it would be
// invisible to anything outside this file, including the Tools-menu item's
// oncommand attribute, which runs in the window's global scope. var
// declarations do attach to the target object, which is what makes
// DoorWorksUI reachable from there. (This is why toggling the menu item
// silently did nothing the first time - DoorWorksUI.toggle() in the
// oncommand hit a ReferenceError, swallowed with no visible error, while
// DoorWorksUI.init() a few lines below still worked fine since it runs in
// this same script's scope.)
var DoorWorksUI = {
    MasterPref: 'browser.doorworks.uiRevisions.enabled',

    // name: the pref 06-doorworks.js sets as a default-branch value.
    // upstream: what stock Firefox/Waterfox ships for it - i.e. what to
    // set on the user branch when switching to "default Waterfox UX".
    // Switching back to "DoorWorks revisions" just clears the user-branch
    // override, letting 06-doorworks.js's default-branch value (always the
    // DoorWorks-revised value) take effect again - so this list does NOT
    // need to repeat the revised values, only the upstream ones to revert
    // to.
    //
    // browser.startup.upgradeDialog.enabled's upstream default is already
    // false (confirmed in browser/app/profile/firefox.js) - 06-doorworks.js
    // setting it false too means toggling this one has no observable
    // effect either way. Left in the list for completeness/future-proofing
    // rather than removed, in case that upstream default ever changes.
    //
    // The three activity-stream widgets.weather.* / system.showWeather
    // sub-flags have no pref-file default anywhere found in this tree
    // (only browser.newtabpage.activity-stream.showWeather itself does,
    // default true) - their upstream value here is an assumption (true,
    // matching showWeather) rather than something confirmed against a
    // found default. Flagged rather than silently guessed.
    Prefs: [
        { name: 'browser.feeds.discovery.enabled', upstream: true },
        { name: 'browser.feeds.menu.enabled', upstream: true },
        { name: 'browser.feeds.preview.enabled', upstream: true },
        { name: 'browser.aboutwelcome.enabled', upstream: true },
        { name: 'browser.startup.upgradeDialog.enabled', upstream: false },
        { name: 'browser.newtabpage.activity-stream.showWeather', upstream: true },
        {
            name: 'browser.newtabpage.activity-stream.widgets.weather.enabled',
            upstream: true // assumed, see comment above
        },
        {
            name: 'browser.newtabpage.activity-stream.system.showWeather',
            upstream: true // assumed, see comment above
        },
        {
            name: 'browser.newtabpage.activity-stream.widgets.system.weather.enabled',
            upstream: true // assumed, see comment above
        },
        // sidebar.revamp and sidebar.verticalTabs are deliberately NOT in
        // this live-toggle list (2026-11-05, moved out after a real
        // crash): flipping them while the browser is running hits a bug
        // in Waterfox's own sidebar code - SidebarState.sys.mjs's
        // "set launcherVisible" calls this[#launcherEl].requestUpdate(),
        // and that launcher element isn't always in a state where that
        // method exists when the pref-change observer
        // (SidebarManager.sys.mjs's handleVerticalTabsPrefChange) fires
        // from our clearUserPref/setBoolPref calls - TypeError, and
        // severely enough to crash the whole browser and corrupt session
        // restore on the next launch. 06-doorworks.js's comment on these
        // same two prefs already flagged this general area as having
        // "known limitations" with the native-vertical-tabs approach;
        // this is that limitation actually materializing. These two
        // prefs now only take effect via 06-doorworks.js's default-branch
        // value - toggling DoorWorks UX changes everything else live, but
        // changing the Lobbies sidebar's vertical-tabs visual specifically
        // needs a full restart, not a live toggle.
        // Bookmarks toolbar: upstream default is "newtab" (shown only on
        // the new-tab page), not a bool - apply() handles string prefs too.
        { name: 'browser.toolbars.bookmarks.visibility', upstream: 'newtab' }
    ],

    isEnabled() {
        return Services.prefs.getBoolPref(this.MasterPref, true);
    },

    // enabled=true -> DoorWorks revisions (clear user-branch override, let
    // 06-doorworks.js's default-branch value apply).
    // enabled=false -> default Waterfox UX (set each pref to its upstream
    // value on the user branch, overriding the DoorWorks default).
    //
    // upstream can be a boolean or a string (e.g.
    // browser.toolbars.bookmarks.visibility's upstream value is "newtab",
    // not a bool) - typeof picks the right Services.prefs setter.
    apply(enabled) {
        for (const { name, upstream } of this.Prefs) {
            if (enabled) {
                Services.prefs.clearUserPref(name);
            } else if (typeof upstream === 'string') {
                Services.prefs.setCharPref(name, upstream);
            } else {
                Services.prefs.setBoolPref(name, upstream);
            }
        }
        this.applyDashboardButtonVisibility(enabled);
        this.refreshLobbiesSidebarTool();
    },

    // The Lobbies sidebar tool (sidebar-lobbies.mjs/"viewLobbiesSidebar") is
    // filtered out of SidebarController.getTools() when this toggle is off
    // (see browser-sidebar.js's getTools(), 2026-11-11 - closes the gap
    // flagged in that file's toolsNameMap comment). getTools() itself only
    // runs when something asks for the tool list; it's not re-evaluated
    // automatically just because this pref changed, since nothing else
    // about sidebar.main.tools or sidebar.revampTools changed. This forces
    // the already-rendered launcher bar (sidebar-main.mjs) to re-render so
    // the Lobbies icon appears/disappears immediately on toggle, the same
    // way browser-sidebar.js itself does for a real sidebar.main.tools
    // pref change (see its sidebarRevampTools preference-getter observer).
    // SidebarController may not exist yet on the very first apply() call at
    // window load (it's wired up later than this script runs) - that's
    // fine, since init()/show() paths read getTools() fresh anyway once
    // the sidebar UI actually loads for the first time.
    refreshLobbiesSidebarTool() {
        if (typeof SidebarController === 'undefined') {
            return;
        }
        if (SidebarController.revampComponentsLoaded && SidebarController.sidebarMain) {
            SidebarController.sidebarMain.requestUpdate();
        }
    },

    // Dashboard and Lobbies buttons (2026-11-04/05): separate toolbar
    // buttons, not the hamburger menu relabeled - per Kevin's correction,
    // the two UX modes should just swap which ones are visible.
    // enabled=true (DoorWorks revisions) shows #doorworks-dashboard-item
    // and #doorworks-lobbies-item, hides #PanelUI-button; enabled=false
    // (default Waterfox UX) is the reverse. Elements may not exist yet on
    // first call (same DOMContentLoaded timing concern as the Tools-menu
    // item below), so this no-ops safely if they're missing - init()
    // re-runs apply() after wiring, which re-triggers this too.
    applyDashboardButtonVisibility(enabled) {
        const dashboardItem = document.getElementById('doorworks-dashboard-item');
        const lobbiesItem = document.getElementById('doorworks-lobbies-item');
        const badgeItem = document.getElementById('doorworks-badge-item');
        const hamburgerItem = document.getElementById('PanelUI-button');
        if (dashboardItem) {
            dashboardItem.hidden = !enabled;
        }
        if (lobbiesItem) {
            lobbiesItem.hidden = !enabled;
        }
        // User credential-badge button (2026-11-11, spec page 7) - shows/
        // hides alongside Dashboard/Lobbies under the same toggle.
        if (badgeItem) {
            badgeItem.hidden = !enabled;
        }
        if (hamburgerItem) {
            hamburgerItem.hidden = enabled;
        }
    },

    toggle() {
        Services.prefs.setBoolPref(this.MasterPref, !this.isEnabled());
    },

    // See the "Toggle pending-request badge (demo)" button in
    // #doorworks-dashboard-panel (main-popupset.inc.xhtml) - demo-only,
    // not wired to any real pending-PII-license-request state.
    toggleDemoBadge() {
        const badge = document.getElementById('doorworks-dashboard-badge');
        if (badge) {
            badge.hidden = !badge.hidden;
        }
    },

    init() {
        this.apply(this.isEnabled());
        // Re-apply whenever the master pref changes, from any window (the
        // Tools-menu item in every open window flips the same pref) - this
        // observer is registered once per browser window, so with more
        // than one window open apply() runs once per window per toggle.
        // Redundant but harmless (each run just sets/clears the same
        // prefs to the same values); not worth the extra bookkeeping to
        // dedupe across windows for a first pass.
        //
        // Services.prefs is a long-lived singleton, not scoped to this
        // window, so the observer function has to be explicitly removed on
        // window close or it (and everything it closes over - `this`,
        // `document`, the whole window) is held forever: every window ever
        // opened and closed over the life of the process stays alive.
        // browser-customtitlebar.js's CustomTitlebar pairs the same
        // addObserver(name, this) with removeObserver(name, this) in its
        // own uninit(), called via a browser-window-unload-begin category
        // entry in BrowserComponents.manifest - that mechanism isn't
        // available here without adding this file to that manifest, which
        // is exactly the new component registration this file's header
        // comment chose to avoid. A window 'unload' listener is the
        // equivalent hook available to a plain loadSubScript-loaded global
        // script like this one. removeObserver needs the exact function
        // reference passed to addObserver, so it's kept in a local rather
        // than passed as a fresh closure each time.
        const onMasterPrefChanged = () => this.apply(this.isEnabled());
        Services.prefs.addObserver(this.MasterPref, onMasterPrefChanged);
        window.addEventListener(
            'unload',
            () => Services.prefs.removeObserver(this.MasterPref, onMasterPrefChanged),
            { once: true }
        );

        // Wire the Tools-menu item's click here via addEventListener rather
        // than an oncommand="" attribute in the XHTML: browser.xhtml sets a
        // CSP (script-src chrome: moz-src: resource:, no 'unsafe-inline')
        // that silently blocks inline event-handler attributes entirely -
        // an oncommand attribute there is a no-op, not an error you'd see
        // anywhere. This is why the first version of this toggle did
        // nothing when clicked, separately from the const-vs-var bug fixed
        // just before this comment was added.
        //
        // The menu item may not exist in the DOM yet when this script runs
        // (global-scripts.js's <script> tags are in browser.xhtml's <head>,
        // which parses before the menu bar's markup in <body> does), so
        // this defers attaching the listener until the document has
        // finished parsing.
        const wireMenuItem = () => {
            const menuItem = document.getElementById('doorworks-toggle-ui');
            if (menuItem) {
                menuItem.addEventListener('command', () => this.toggle());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wireMenuItem, { once: true });
        } else {
            wireMenuItem();
        }

        // Dashboard button: open its arrow panel on click, and re-apply
        // visibility now that the toolbar markup actually exists (the first
        // apply() call above may have no-opped if this ran before
        // DOMContentLoaded).
        const wireDashboardButton = () => {
            this.applyDashboardButtonVisibility(this.isEnabled());
            const button = document.getElementById('doorworks-dashboard-button');
            const panel = document.getElementById('doorworks-dashboard-panel');
            if (button && panel) {
                button.addEventListener('command', () => {
                    panel.openPopup(button, 'bottomright topright');
                });
            }
            // Demo-only badge toggle (2026-11-11) - see the comment on this
            // button in main-popupset.inc.xhtml. No real PII-license-request
            // backend exists to drive #doorworks-dashboard-badge, so this is
            // just a way to show what the spec's pending-request indicator
            // looks like during a demo.
            const badgeToggle = document.getElementById('doorworks-dashboard-toggle-demo-badge');
            if (badgeToggle) {
                badgeToggle.addEventListener('command', () => this.toggleDemoBadge());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wireDashboardButton, { once: true });
        } else {
            wireDashboardButton();
        }

        // User credential-badge button (2026-11-11, spec page 7) - opens
        // its own small arrow panel, separate from wireDashboardButton
        // above since it's a different button/panel pair; same
        // DOMContentLoaded-deferred wiring pattern.
        const wireBadgeButton = () => {
            const button = document.getElementById('doorworks-badge-button');
            const panel = document.getElementById('doorworks-badge-panel');
            if (button && panel) {
                button.addEventListener('command', () => {
                    panel.openPopup(button, 'bottomright topright');
                });
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wireBadgeButton, { once: true });
        } else {
            wireBadgeButton();
        }
    }
};

DoorWorksUI.init();
