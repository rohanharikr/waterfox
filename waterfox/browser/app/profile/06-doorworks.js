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
