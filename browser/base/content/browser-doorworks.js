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
// The "Civic" theme (2026-12-11, spec v08 p.13-14 + Kevin's Dec 10 11:15pm
// email): "The trademark 'banner' was implemented as a Firefox theme."
// Kevin's manifest is shipped verbatim at
// chrome://browser/content/doorworks-civic-theme/manifest.json (registered
// as plain static jar.mn entries, same low-risk pattern this file's own
// header comment already uses for the DoorWorks scripts themselves - no
// moz.build/AddonManager-component registration, just two more lines in the
// jar.mn list that already exists). The one deliberate deviation from
// Kevin's literal manifest: no filename deviation needed this time (unlike
// the original "NovaCivic3.jpg" workaround for a space in "Nova Civic3.jpg"
// - jar.mn's source/dest pairs are whitespace-tokenized, so a literal space
// in a jar.mn-registered filename would break the build. "gold-plain.jpg"
// has no space, so it's registered under its real name as-is.
//
// UPDATE (2026-12-16): swapped to the Waterfox-specific manifest/image
// Kevin sent 2026-12-14 (the one shipped before this was Firefox-only and
// never actually correct for Waterfox - see Kevin's Dec 14/15 emails on
// the "How the certificate-based vault encryption actually works" thread).
// This is also the first time the real asset has been available - the
// prior "NovaCivic3.jpg" was a generated placeholder gradient approximating
// the old manifest's colors, since Kevin's actual image was an email
// attachment with no filesystem access in that session. gold-plain.jpg
// here is the real file. toolbar/frame are swapped relative to the old
// manifest (toolbar is now the light color, frame the dark one), which
// also required re-deriving the contrast-override colors below - see
// applyContrastOverrides()'s own comment for that.
//
// AddonManager.installTemporaryAddon() needs a real nsIFile (a directory or
// .xpi on disk), not a chrome:// URI - chrome:// resources may live inside
// a packed omni.ja with no real on-disk path. So this fetches the two
// chrome:// resources (manifest.json, gold-plain.jpg - both contentaccessible
// per this file's %content line) and writes them out to a real directory
// under the profile folder once, then installs/enables from there. This
// mirrors the "temporary add-on" mechanism behind about:debugging's "Load
// Temporary Add-on" - a real, supported Gecko capability, not something
// improvised - chosen specifically because it needs no moz.build/
// BuiltInThemes.sys.mjs registration (see that file's own
// maybeInstallBuiltinAddon()/BuiltInThemeConfig.sys.mjs machinery, which
// *would* need exactly that kind of registration this project avoids).
//
// Caveat this mechanism doesn't hide: a temporary add-on install does not
// survive a full browser restart (same as any about:debugging temporary
// extension) - it needs re-installing each session. A real built-in-theme
// registration would survive restarts, but at the cost of the build-system
// risk this project has consistently avoided elsewhere. Revisit if that
// restart gap ever actually blocks a demo.
var DoorWorksCivicTheme = {
    AddonId: 'doorworks-civic-theme@osmio.dev',
    PriorThemePref: 'browser.doorworks.priorThemeID',
    _installing: false,

    async _ensureFilesOnDisk() {
        const dir = PathUtils.join(PathUtils.profileDir, 'doorworks-civic-theme');
        await IOUtils.makeDirectory(dir, { ignoreExisting: true });
        const files = [
            ['manifest.json', 'chrome://browser/content/doorworks-civic-theme/manifest.json'],
            ['gold-plain.jpg', 'chrome://browser/content/doorworks-civic-theme/gold-plain.jpg']
        ];
        for (const [name, chromeUrl] of files) {
            const destPath = PathUtils.join(dir, name);
            // Re-fetch every time rather than checking existence first -
            // this is a handful of KB, runs at most once per DoorWorks
            // toggle, and guarantees the on-disk copy can never drift from
            // whatever's actually packaged if this file is ever updated.
            const response = await fetch(chromeUrl);
            const bytes = new Uint8Array(await response.arrayBuffer());
            await IOUtils.write(destPath, bytes);
        }
        return dir;
    },

    // enabled=true: remember whatever theme was active (only if we haven't
    // already stashed one from an earlier toggle-on this session, so
    // repeated toggling doesn't eventually stash "Civic" itself as the
    // thing to restore), install/enable Civic.
    // enabled=false: re-enable the stashed prior theme, falling back to
    // Firefox's own default theme if that lookup fails for any reason
    // (uninstalled, id typo, etc.) - never leave the user on Civic with no
    // way back short of this file working correctly.
    async apply(enabled) {
        if (this._installing) {
            return; // best-effort de-dup for rapid toggle clicks
        }
        this._installing = true;
        try {
            if (enabled) {
                const currentId = Services.prefs.getStringPref('extensions.activeThemeID', 'default-theme@mozilla.org');
                if (currentId !== this.AddonId && !Services.prefs.prefHasUserValue(this.PriorThemePref)) {
                    Services.prefs.setStringPref(this.PriorThemePref, currentId);
                }
                const dir = await this._ensureFilesOnDisk();
                const nsIFile = Components.classes['@mozilla.org/file/local;1'].createInstance(Components.interfaces.nsIFile);
                nsIFile.initWithPath(dir);
                const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
                // installTemporaryAddon, not getInstallForFile/.install() -
                // deliberately: this is an unsigned theme, and the normal
                // install path enforces Mozilla's addon-signing requirement
                // in a release-configured build, which this would always
                // fail. installTemporaryAddon is the same unsigned-friendly
                // mechanism about:debugging's "Load Temporary Add-on" uses
                // (see this object's header comment) - that's what makes
                // the "doesn't survive a restart" trade-off worth it.
                let addon = await AddonManager.installTemporaryAddon(nsIFile);
                if (addon && !addon.isActive) {
                    await addon.enable();
                    addon = await AddonManager.getAddonByID(addon.id);
                }
            } else {
                const priorId = Services.prefs.getStringPref(this.PriorThemePref, 'default-theme@mozilla.org');
                const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
                const prior = await AddonManager.getAddonByID(priorId) || await AddonManager.getAddonByID('default-theme@mozilla.org');
                if (prior) {
                    await prior.enable();
                }
                Services.prefs.clearUserPref(this.PriorThemePref);
            }
        } catch (e) {
            // Best-effort, same posture as the rest of this file's
            // DOM-lookup guards - a failed theme swap shouldn't break
            // DoorWorks toggling itself, just leave the toolbar colors
            // wrong until this is retried (e.g. next toggle).
            console.error(`DoorWorks: Civic theme apply(${enabled}) failed: ${e}`);
        } finally {
            this._installing = false;
        }
    }
};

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
        this.applyChromeVisibility(enabled);
        this.applyContrastOverrides(enabled);
        this.refreshLobbiesSidebarTool();
        // Not awaited, same as refreshLobbiesSidebarTool/DoorWorksLobbiesUI
        // elsewhere in this codebase - apply() itself stays synchronous,
        // the theme swap happens in the background. See
        // DoorWorksCivicTheme's own header comment for the full mechanism
        // and its honest caveats (placeholder image, no restart survival).
        DoorWorksCivicTheme.apply(enabled).catch(e =>
            console.error(`DoorWorks: Civic theme toggle failed: ${e}`)
        );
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

    // Top-bar chrome removal (2026-12-11, spec v08 p.3 + the TheDoorWorksUX.png
    // Kevin attached, which crosses out the tab strip and the entire nav-bar
    // row in red): "There's no address bar nor forwared/back buttons. In
    // their place there will be breadcrumbs..." The bookmarks bar is already
    // handled correctly via the browser.toolbars.bookmarks.visibility pref
    // in 06-doorworks.js/this.Prefs above - "never" vs. upstream "newtab" -
    // so it's not duplicated here. This only covers what isn't already a
    // plain pref: the tab strip, back/forward, and the urlbar, none of which
    // have an upstream pref that hides them outright.
    //
    // Deliberately NOT touching #stop-reload-button - the spec only lists
    // the address bar and forward/back as removed; the Refresh icon stays
    // ("Next to that is the Refresh icon") per the Top Bar section.
    //
    // Same hidden-attribute toggle pattern as applyDashboardButtonVisibility
    // above, for the same reason: this needs to be instantly reversible by
    // flipping DoorWorksUI back off, since that's the escape hatch for
    // testing/navigating normally that this file's header comment already
    // promises elsewhere (no new pref, no restart required).
    applyChromeVisibility(enabled) {
        const tabsToolbar = document.getElementById('TabsToolbar');
        const backButton = document.getElementById('back-button');
        const forwardButton = document.getElementById('forward-button');
        const urlbarContainer = document.getElementById('urlbar-container');
        const breadcrumbContainer = document.getElementById('doorworks-breadcrumb-container');
        if (tabsToolbar) {
            tabsToolbar.hidden = enabled;
        }
        if (backButton) {
            backButton.hidden = enabled;
        }
        if (forwardButton) {
            forwardButton.hidden = enabled;
        }
        if (urlbarContainer) {
            urlbarContainer.hidden = enabled;
        }
        // Let the breadcrumb trail actually take the space the urlbar
        // vacates, rather than leaving a gap - flex:1 only while DoorWorks
        // revisions are on; back to its small intrinsic width otherwise so
        // it doesn't crowd the (now-visible-again) urlbar next to it.
        if (breadcrumbContainer) {
            breadcrumbContainer.style.flex = enabled ? '1' : '';
        }
    },

    // Contrast fix (2026-12-11, found by Rohan screenshotting the Civic
    // theme against the real spec): the Civic theme's `colors` only cover
    // `toolbar`/`sidebar`/`icons`/etc (see doorworks-civic-theme/manifest.json),
    // which isn't exhaustive - some chrome elements don't read any of those
    // keys at all. The clearest case: the vertical-tabs sidebar's native
    // "new tab" button (#vertical-tabs-newtab-button, relabeled "New Lobby"
    // by the Tab->Lobby locale sweep) renders its icon/label at a dimmed
    // opacity by Firefox's own default styling, independent of theme colors
    // entirely - so even with sidebar_text: white set, it stayed low-
    // contrast against the dark navy sidebar background. Rather than chase
    // every such element through Firefox's internal CSS one at a time,
    // this injects a small scoped stylesheet directly into the chrome
    // document while DoorWorks is enabled, forcing full-opacity text on
    // the specific elements found to be unreadable, and removes it when
    // disabled - same instant-escape-hatch shape as applyChromeVisibility
    // above. If more low-contrast elements turn up in later screenshots,
    // add their selectors to STYLE_TEXT below rather than building a new
    // mechanism.
    //
    // UPDATE (2026-12-16): the Waterfox-specific manifest swapped in this
    // same day swaps toolbar/frame relative to the old Firefox-only one -
    // toolbar is now the light color (rgb(171,213,255)) and frame the dark
    // one (rgb(33,49,96)), the reverse of before. These elements render
    // against the toolbar, so the override color flipped from white to the
    // dark navy to stay readable against the now-light toolbar background.
    // Also added #doorworks-dashboard-button/#doorworks-lobbies-button here
    // - same underlying bug as the newtab button above (their <label>
    // children don't reliably pick up the manifest's toolbar_text/icons
    // colors), newly visible once they started rendering against the
    // theme_frame image instead of a flat color.
    //
    // UPDATE 2 (2026-12-16, real build, Rohan's first screenshot): the swap
    // above was not sufficient on its own - the active Lobby's title,
    // rendered in the window-frame/title-strip region (not any element
    // this file controls), was unreadable: dark text on the dark navy
    // frame region. First root-cause attempt, found in
    // toolkit/modules/LightweightThemeConsumer.sys.mjs: Firefox decides
    // whether native chrome should use light- or dark-scheme text from
    // theme.toolbar's own brightness alone (_isToolbarDark), not frame's.
    // Fixed (partially - see UPDATE 3) with properties.color_scheme: "dark"
    // in the manifest, plus properties.content_color_scheme: "light"
    // alongside it so NTP content text didn't also flip as a side effect.
    //
    // UPDATE 3 (2026-12-16, real build, Rohan's second screenshot): the
    // title text was still unreadable after UPDATE 2 - color_scheme wasn't
    // the actual mechanism controlling it. Found the real one in
    // toolkit/components/extensions/schemas/theme.json: the legacy
    // `textcolor` color key (which is what frame/titlebar text historically
    // read) is explicitly marked "deprecated ... ignored in Firefox >= 70,
    // use theme.colors.tab_background_text instead" - and this manifest
    // never set tab_background_text (or tab_text, its active-tab
    // counterpart) at all, so that text was always using Firefox's
    // uncontrolled default, regardless of color_scheme. Fixed by adding
    // both to the manifest's colors, set to white to read against the dark
    // navy frame.
    //
    // UPDATE 4 (2026-12-16, real build, Rohan's third screenshot): STILL
    // unreadable after UPDATE 3 - also noticed "bad shadows" on the text,
    // which turned out to be the real clue. Traced it all the way through
    // this time: toolkit/themes/shared/global-shared.css has a text-shadow
    // rule keyed on two *attributes* (lwtheme-image, lwtheme-brighttext),
    // not any color CSS variable directly - a white-glow shadow when only
    // lwtheme-image is set, a black shadow when lwtheme-brighttext is also
    // set. Those attributes are computed in
    // toolkit/modules/LightweightThemeConsumer.sys.mjs's _hasDarkFrame():
    // when the theme has a header image (ours does - theme_frame), it
    // deliberately skips the background-color check and falls back to
    // `colors.textcolor` alone, defaulting to black if unset. So despite
    // UPDATE 3's comment above - correct that `textcolor` is ignored for
    // directly *painting* frame text (superseded by tab_background_text,
    // as the schema says) - it's still read by this specific brightness
    // heuristic, and this manifest never set it, so it defaulted to black,
    // which computed as "not a dark frame" even though our frame plainly
    // is, leaving lwtheme-brighttext unset and the wrong (white-glow)
    // shadow applied against dark text - exactly the "no contrast and bad
    // shadows" symptom. Fixed by setting colors.textcolor to white
    // alongside tab_background_text/tab_text (which still do their own,
    // separate, correct job) - this is the one case in this theme where a
    // "deprecated" key is still load-bearing, not dead weight.
    //
    // color_scheme/content_color_scheme from UPDATE 2, and
    // tab_background_text/tab_text from UPDATE 3, are all kept - each
    // addresses a genuinely different code path, not alternate attempts at
    // the same one.
    //
    // UPDATE 5 (2026-12-17, real build, Rohan's fourth screenshot): title
    // text contrast is now confirmed fixed (UPDATE 4 worked). But the
    // screenshot also showed a hard vertical seam between dark-navy frame
    // and the gold image - the "weird clipping blue and gold" Rohan flagged
    // back when this first came up. Root cause, found in
    // browser/themes/shared/browser-shared.css: theme_frame (our
    // gold-plain.jpg) is hardcoded by Firefox itself to
    // `background-position: right top; background-repeat: no-repeat;`
    // with `background-size: auto` - not configurable from the manifest at
    // all (that's only true of the separate `additional_backgrounds` key,
    // which we don't use). gold-plain.jpg is 640x360px; any window wider
    // than that shows the image anchored to the top-right at native size,
    // with the plain `frame` color (navy) filling the rest of the width to
    // its left - exactly the seam in the screenshot, at almost exactly
    // (window width - 640px) from the left edge. Fixed by overriding the
    // `--toolbox-background-size` custom property (also only settable via
    // CSS, not the manifest) to `cover` for the header-image layer, so the
    // image scales up to span the full toolbox width instead of sitting at
    // native size - scoped to `:root[lwtheme-image]` here rather than
    // patching browser-shared.css directly, since that file is shared by
    // every theme (including stock Waterfox's own), and this stylesheet
    // only gets inserted while DoorWorks mode (and therefore the Civic
    // theme) is active. Not yet confirmed by a rebuild screenshot.
    //
    // UPDATE 6 (2026-12-17, Rohan's design feedback on the UPDATE 4/5
    // build, no new screenshot yet): two things he explicitly doesn't
    // want, not bugs this time:
    // 1. The text-shadow UPDATE 4 relies on (via lwtheme-brighttext) to
    //    make title-strip text readable - he finds any shadow on text/
    //    icons "weird" regardless of which variant. Killed outright with
    //    `text-shadow: none !important` on `:root[lwtheme-image]` - this
    //    overrides both of global-shared.css's shadow rules (the
    //    white-glow default and UPDATE 4's black one) without touching
    //    the color fixes themselves, which don't depend on the shadow.
    // 2. The vertical-tabs sidebar list (the "Lobby" rows in the native
    //    tabs-as-sidebar launcher, light-blue background) is unreadable -
    //    white text on light blue. Root cause: `tab_background_text`
    //    (added in UPDATE 3, white, to fix *frame-region* tab-label text)
    //    isn't scoped to the frame - LightweightThemeManager.sys.mjs
    //    maps it straight to the general `textcolor`/`--lwt-text-color`
    //    slot, which is also what unselected `.tab-label` text in the
    //    vertical-tabs list inherits. There's no separate manifest key for
    //    "vertical-tab-list text" vs "frame-region tab text" - same color
    //    key, two different backgrounds (dark navy frame vs. light-blue
    //    sidebar) that need opposite text colors. Can't fix in the
    //    manifest without breaking one or the other; fixed with a scoped
    //    override instead, forcing unselected vertical-tab labels back to
    //    dark navy - the selected/active pill already renders dark text
    //    correctly (it uses --tab-selected-textcolor, a separate slot UPDATE
    //    3 never touched) so it's deliberately left alone here.
    // Neither of these is yet confirmed by a rebuild screenshot.
    //
    // UPDATE 7 (2026-12-17, same feedback message as UPDATE 6, plus two
    // more asks): (a) the badge toolbar button's icon was a bare emoji
    // glyph (macOS renders it as a filled/gradient-looking circle) - he
    // wants it flat like the sidebar's own icons. Switched to a real
    // image attribute using Firefox's existing flat single-path account
    // icon (chrome://browser/skin/fxa/avatar.svg) - see
    // navigator-toolbox.inc.xhtml's own comment on this button for
    // detail. (b) UPDATE 6's vertical-tab-list fix used dark navy
    // (rgb(33,49,96), matching the Dashboard/Lobbies/breadcrumb toolbar
    // overrides), but he specifically wants the *sidebar's* text/icons
    // black, not navy - navy is for the top bar. Changed this rule's
    // color to plain black, and changed the manifest's `sidebar_text`
    // (which drives the separate native sidebar-launcher document's own
    // icon row - gear/history/bookmarks/home - via that document's own
    // contentTheme.js, a different code path this stylesheet can't reach
    // at all since it lives in a different document) from navy to black
    // too, so both halves of what reads as "the sidebar" match. The
    // selected/active tab pill was already rendering black correctly
    // (confirmed by Rohan's screenshot) and uses a separate color slot
    // this change doesn't touch, so it's unaffected either way.
    //
    // UPDATE 8 (2026-12-17, Rohan's rebuild screenshot after UPDATE 7):
    // confirmed quit+relaunch fixed the stale-process problem (both the
    // flat badge icon and black unselected-row text showed up correctly
    // this time) - but it surfaced that UPDATE 7's "the selected pill was
    // already rendering black correctly" note in UPDATE 7 was wrong: the
    // selected tab's label text AND its close-button ("x") icon are now
    // white, unreadable against the light-blue selected-pill background.
    // Root cause, found in browser/themes/shared/tabbrowser/tabs.css: the
    // selected tab's label color and close-button fill both read
    // `var(--tab-selected-textcolor)`, which maps directly to the
    // manifest's `tab_text` key - still white, since that's what the
    // frame-region title-strip text needs (UPDATE 3). Exactly the same
    // shape of bug as UPDATE 6/7's unselected-row fix: one color key
    // (`tab_text` this time, `tab_background_text` last time) serving two
    // backgrounds that need opposite colors (dark navy frame vs.
    // light-blue selected pill). Fixed the same way - a scoped override,
    // this time targeting `:is([selected], [multiselected])` instead of
    // `:not(...)`, covering both `.tab-label` and `.tab-close-button`
    // (the close button's own rule in tabs.css sets `fill:
    // var(--tab-selected-textcolor)` specifically, confirmed by reading
    // that file directly, not assumed). Not yet confirmed by a rebuild
    // screenshot.
    _contrastStyleEl: null,
    applyContrastOverrides(enabled) {
        const STYLE_ID = 'doorworks-contrast-overrides';
        const STYLE_TEXT = `
            #vertical-tabs-newtab-button,
            #tabs-newtab-button {
                opacity: 1 !important;
                color: rgb(0, 0, 0) !important;
                fill: rgb(0, 0, 0) !important;
            }
            #doorworks-breadcrumb-trail,
            #doorworks-breadcrumb-trail * {
                color: rgb(33, 49, 96) !important;
            }
            #doorworks-dashboard-button,
            #doorworks-dashboard-button *,
            #doorworks-lobbies-button,
            #doorworks-lobbies-button * {
                color: rgb(33, 49, 96) !important;
                fill: rgb(33, 49, 96) !important;
            }
            :root[lwtheme-image] {
                --toolbox-background-size: cover, auto !important;
                text-shadow: none !important;
            }
            #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab:not([selected], [multiselected]) .tab-label,
            #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab:not([selected], [multiselected]) .tab-icon-image {
                color: rgb(0, 0, 0) !important;
                fill: rgb(0, 0, 0) !important;
            }
            #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab:is([selected], [multiselected]) .tab-label,
            #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab:is([selected], [multiselected]) .tab-icon-image,
            #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab:is([selected], [multiselected]) .tab-close-button {
                color: rgb(0, 0, 0) !important;
                fill: rgb(0, 0, 0) !important;
            }
        `;
        if (!enabled) {
            if (this._contrastStyleEl && this._contrastStyleEl.isConnected) {
                this._contrastStyleEl.remove();
            }
            this._contrastStyleEl = null;
            return;
        }
        if (document.getElementById(STYLE_ID)) {
            return;
        }
        const styleEl = document.createXULElement
            ? document.createElementNS('http://www.w3.org/1999/xhtml', 'style')
            : document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.textContent = STYLE_TEXT;
        (document.head || document.documentElement).appendChild(styleEl);
        this._contrastStyleEl = styleEl;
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
            // Same re-apply-after-DOM-exists reasoning as the line above -
            // the chrome-removal elements (TabsToolbar, urlbar-container,
            // etc.) are also toolbar markup that may not exist yet on the
            // first apply() call at script-load time.
            this.applyChromeVisibility(this.isEnabled());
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
