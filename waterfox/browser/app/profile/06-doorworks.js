#filter dumbComments emptyLines

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// DoorWorks runs this browser as an application shell (initial enrollment,
// registration authority, MOA manager, password vault manager), not as a
// general-purpose web browser. This file turns off chrome aimed at everyday
// browsing that has no role in that shell. It's a first pass, scoped to
// elements that are clearly general-browsing-only; anything tied to actual
// navigation, tabs, or bookmarks is left alone pending the DoorWorks mock-ups
// (see the left-sidebar tabs-to-bookmarks conversion, tracked separately).

// Master toggle for everything below (see browser-doorworks.js, which reads
// and watches this pref, and the new Tools-menu item that flips it): true
// means "DoorWorks revisions" (this file's defaults, as-is below), false
// means "default Waterfox UX" (browser-doorworks.js overrides the prefs
// below back to their upstream values on the user branch). Kevin asked for
// a way to switch between the two (2026-10-26 email) - this is that
// mechanism. Defaults to revisions-on, i.e. unchanged from before this
// toggle existed.
pref("browser.doorworks.uiRevisions.enabled", true);

// Feed discovery: the RSS/Atom icon in the address bar and the feed preview
// page have no purpose in the DoorWorks panels.
pref("browser.feeds.discovery.enabled", false);
pref("browser.feeds.menu.enabled", false);
pref("browser.feeds.preview.enabled", false);

// Skip the "Welcome to Waterfox" onboarding tour and the post-update
// "what's new" dialog. Both are marketing/orientation flows for a general
// web browser audience; DoorWorks users land straight on the app's own
// dashboard.
pref("browser.aboutwelcome.enabled", false);
pref("browser.startup.upgradeDialog.enabled", false);

// New tab page: no need for the weather widget in an enrollment/vault app.
pref("browser.newtabpage.activity-stream.showWeather", false);
pref("browser.newtabpage.activity-stream.widgets.weather.enabled", false);
pref("browser.newtabpage.activity-stream.system.showWeather", false);
pref("browser.newtabpage.activity-stream.widgets.system.weather.enabled", false);

// Lobbies (the left bar): per Kevin's v2 spec ("DoorWorks Specification and
// Markups", 2026-10-27), the left bar shows "similar graphics" to Waterfox's
// tabs, but used for bookmark-like saved Indoor Space lobbies instead of
// ordinary browsing tabs - pin/unpin, drag to reorder, X to remove, scroll
// when the list overflows, a settings icon at the bottom.
//
// This turns on Firefox's own modern sidebar + vertical-tabs feature
// (sidebar.revamp / sidebar.verticalTabs - see browser/components/sidebar/
// browser-sidebar.js) as the base to build "Lobbies" from, rather than
// writing a tab strip from scratch: it already puts the tab list in the
// left bar, already supports pin (top section, separator, then the rest),
// drag-to-reorder, and scrolling when the list overflows - all of which the
// spec describes identically. sidebar.visibility=always-show matches the
// spec's always-visible left bar (not an auto-hiding one).
//
// Not done by this alone: moving the remove ("X") control to the
// upper-left corner of each entry (native Firefox puts it on hover, not a
// fixed corner), and the spec's bookmark-like persistence - "recent
// lobbies will be saved at the top of the 'other' lobbies after they are
// closed" is not how native open/vertical tabs behave (a closed tab is
// just gone); that needs real new storage/UI work, tracked separately.
// This pref change alone is a visible first slice: the tab list now lives
// in the left bar with pin/drag/scroll working, nothing more.
//
// Relabeling "Tabs" to "Lobbies" anywhere Firefox's own UI names it: this
// comment used to say "NOT yet built" here, which was stale - the rename
// was already well underway (tabbrowser.ftl, tabContextMenu.ftl,
// menubar.ftl, sidebar.ftl and others) by the time this was noticed
// (2026-12-10), just not reflected in this comment. Completed the sweep
// the same day across every remaining browser/locales/en-US/**/*.ftl
// value: every user-visible "Tab"/"Tabs" string now reads "Lobby"/
// "Lobbies" (message IDs, Fluent term/message cross-references, and
// keyboard-shortcut names like "Ctrl+Tab" were deliberately left alone -
// those aren't user-visible labels). Verified with the real Fluent parser
// (0 syntax errors across all 103 files) and a script checking every
// cross-file message reference still resolves - not visually verified,
// since this browser can't be built or run from a sandbox; worth a real
// build to confirm the rendered UI reads right.
// 2026-11-05: live-toggling these two via browser-doorworks.js's "DoorWorks:
// Toggle Revised UI" menu item (clearUserPref/setBoolPref while the browser
// is already running) hits a real crash in Waterfox's own sidebar code -
// SidebarState.sys.mjs's "set launcherVisible" calls
// this[#launcherEl].requestUpdate(), which isn't always callable at the
// moment the pref-change observer in SidebarManager.sys.mjs fires. These two
// prefs were removed from that toggle's live Prefs list for exactly this
// reason (see browser-doorworks.js's comment there) - they're set here as
// default-branch values only, meaning a full restart is needed to change the
// Lobbies sidebar's vertical-tabs visual, not a live toggle.
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.visibility", "always-show");

// Adds the new "lobbies" sidebar tool (sidebar-lobbies.mjs, registered in
// browser-sidebar.js's generateSidebarsMap/toolsNameMap, 2026-11-06) to the
// launcher bar's icon list, alongside Firefox's built-in tools. Set
// explicitly as the full list (not just appending "lobbies" via some other
// mechanism) because the upstream default for this pref is an empty string
// that only gets populated with SidebarManager.sys.mjs's own hardcoded
// DEFAULT_LAUNCHER_TOOLS constant on a migration path for new profiles -
// setting it directly here is more reliable than depending on that
// migration logic to run and then trying to append to its result.
pref("sidebar.main.tools", "aichat,syncedtabs,history,bookmarks,opentabs,lobbies");

// Top bar: "The bookmarks bar will be removed." (spec). Upstream default is
// "newtab" (only shown on the new-tab page); "never" hides it everywhere.
pref("browser.toolbars.bookmarks.visibility", "never");
