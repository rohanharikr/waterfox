# DoorWorks changes to Waterfox

Purpose: a single reference listing everything DoorWorks has added or changed
in this Waterfox tree, so that if the project ever needs to pivot to a fresh
Firefox ESR fork (per Kevin, Dec 15 2026 — "continue to develop on Waterfox,
make good notes of our edits so we can pivot to Firefox if the need arises"),
there's a concrete punch list instead of a full-tree diff.

Current base: Firefox ESR 153 (confirmed via `config/milestone.txt` /
`browser/config/version_display.txt` = `153.6.0` / `153.6.0esr`, plus real
upstream `[ESR 153]`-labeled commits merged into the branch, most recently
Dec 1 2026).

Everything below lives on the `current` branch. All DoorWorks-specific
commits have `doorworks` (any case) in the commit message, so
`git log --oneline --grep=doorworks -i` finds the full set (35 commits as of
Dec 2026).

---

## New DoorWorks component (`browser/components/doorworks/`)

Self-contained module, not a Firefox-upstream directory — the easiest part
to port wholesale to a fresh fork.

- `DoorWorksLobbies.sys.mjs` — door-link entry point: intercepts a
  `#doorworks-entry`-marked https navigation, verifies it, routes into a
  Lobby. Historical note: an earlier `doorworks://` custom-scheme approach
  was abandoned (header comment explains why — an unrelated Gecko
  protocol-handler bug where tab loading state never cleared after channel
  substitution) in favor of this fragment-marker-on-https approach.
- `DoorWorksDoorLink.sys.mjs` — door-link signature verification (WebCrypto
  port of the original Node-side `door-link.js` from the keeweb repo), plus
  `pqsigvalue`/`pqkey` hybrid (classical + ML-DSA) signature support.
- `DoorWorksDeviceLink.sys.mjs` — second-device enrollment (WebCrypto port
  of `device-link.js`), including the approval-signing fix where the
  signature algorithm is now derived from the actual key rather than
  caller-supplied.
- `DoorWorksExtensionTrust.sys.mjs` — "Check Code Signatures" verification
  primitive for a bundled extension.
- `content-scripts/doorworks-page-signature.js` — content-script signature
  verification for signed AES/Lobby pages (e.g. the Building Permit demo
  page). Not yet registered into a real `content_scripts` manifest entry —
  nothing injects it into live pages yet, since no real signed Lobby page
  exists to test against.
- `thirdparty/noble-post-quantum/` — vendored ML-DSA (and supporting
  curve/hash) library, needed by the PQ signature work above. Has its own
  `moz.build` registering all 9 `.sys.mjs` files for `moz-src://` packaging
  — required, or ML-DSA fails to load at runtime with a
  "Failed to load moz-src://..." error (this was a real bug, fixed Dec 14).
- `update-cert-contractor.pem` — the Contractor code-signing certificate
  used by the update-manifest verifier (see keeweb repo for the signer
  tooling).
- `CERT_STORE_SIGNING_DESIGN.md` — design doc only, no code, for cert-store
  based signing.
- `moz.build` — registers the above; also had to be extended to visit the
  `thirdparty/` subdirectory (see PQ lib note above).

## Browser chrome — new files

- `browser/base/content/browser-doorworks.js` — the DoorWorks UX toggle
  (default Waterfox UI vs. DoorWorks shell), chrome removal (urlbar, tabs,
  back/forward, bookmarks bar) under the toggle, and
  `applyContrastOverrides()` (scoped style injection fixing low-opacity
  text against the navy Civic theme).
- `browser/base/content/browser-doorworks-breadcrumbs.js` — the breadcrumb
  trail that replaces the address bar under the DoorWorks toggle. Room
  names come from the page's real `<title>` (`roomNameFromTitle`), with a
  URL-derived fallback. Dedups via truncation on loop/revisit. Has a scheme
  guard (http/https only) fixing a bug where an internal page's title
  (observed as the literal app version string, e.g. "153.6") leaked in as a
  bogus pre-navigation trail entry.
- `browser/base/content/browser-doorworks-lobbies.js` — Lobbies sidebar
  UI/backend glue (pinned Lobbies, "Other Lobbies" bucket,
  `allowedHttpsHosts` dev-pref allowlist wiring).
- `browser/base/content/browser-doorworks-devicelink.js` — "Add a
  device…"/"Scan a device request…" panel UI. Anchored to the stable
  `#doorworks-badge-button` toolbar button (an earlier version anchored to
  a button inside the closing badge panel, which destroyed the anchor's
  frame mid-close — fixed Dec 14).
- `browser/base/content/doorworks-vendor-qrcode.js` — vendored QR code
  generation for the device-link "Add a device" flow.
- `browser/base/content/doorworks-civic-theme/` — the Civic theme
  (`manifest.json` + background image). As of Dec 16, this is the
  Waterfox-specific manifest Kevin sent Dec 14 (`gold-plain.jpg`, real
  asset, toolbar/frame colors swapped relative to the original Firefox-only
  version that was in the tree before). The contrast-override colors in
  `browser-doorworks.js`'s `applyContrastOverrides()` were re-derived to
  match (toolbar is now the light color, so override text flipped from
  white to the dark navy), and extended to cover the Dashboard/Lobbies
  toolbar buttons (same underlying "doesn't read theme colors" bug as the
  sidebar newtab button). The old Firefox-only manifest/image
  (`NovaCivic3.jpg`, a generated placeholder gradient, not a real asset)
  was removed — if a Firefox pivot ever happens, that's the one piece that
  would need to be swapped back, not carried over as-is.
  A real build surfaced a second, deeper issue the CSS overrides above
  don't fix on their own: the window-frame/title-strip text (the active
  Lobby's name) was unreadable against the dark frame region, with visibly
  wrong (white-glow instead of black) text shadows. Three attempts were
  needed to actually fix this:
  1. `properties.color_scheme: "dark"` in the manifest (a real WebExtension
     theme key), reasoning that Firefox's light/dark native-chrome-text
     heuristic (`LightweightThemeConsumer.sys.mjs`'s `_isToolbarDark`) keys
     off `theme.toolbar`'s brightness alone, not `frame`'s. Confirmed
     insufficient by a screenshot — no visible change.
  2. `tab_background_text`/`tab_text`, white, reasoning that the legacy
     `textcolor` color key is explicitly deprecated and "ignored in
     Firefox >= 70" per `toolkit/components/extensions/schemas/theme.json`,
     replaced by these two keys (neither of which this manifest had ever
     set). Also confirmed insufficient by a screenshot — still no contrast,
     still bad shadows.
  3. The actual root cause: a *different* mechanism entirely governs the
     bad text-shadow symptom. `toolkit/themes/shared/global-shared.css` has
     a text-shadow rule keyed on the `lwtheme-image`/`lwtheme-brighttext`
     DOM attributes (black shadow when `lwtheme-brighttext` is set, a wrong
     white-glow shadow otherwise). Those attributes are computed by
     `LightweightThemeConsumer.sys.mjs`'s `_hasDarkFrame()`, which —
     specifically when a theme has a header image (ours does,
     `theme_frame: gold-plain.jpg`) — skips the background-color check
     entirely and falls back to the legacy `colors.textcolor` key
     (defaulting to black if unset), *independent* of `textcolor`'s
     deprecation for direct text-painting purposes (which `tab_background_
     text`/`tab_text` correctly supersede). Since this manifest never set
     `textcolor`, `_hasDarkFrame()` always saw black → always computed
     "not dark frame" → `lwtheme-brighttext` never got set → wrong shadow
     always applied. Fix: added `"textcolor": "rgb(255, 255, 255)"` to the
     manifest. All three of `color_scheme`/`content_color_scheme`,
     `tab_background_text`/`tab_text`, and `textcolor` are kept together —
     each addresses a genuinely different code path, not alternate
     attempts at the same one. **Confirmed fixed by Rohan's Dec 17
     screenshot** — title-strip text is now legible against the navy
     frame.
  The same screenshot surfaced the separately-reported hard vertical seam
  between the dark-navy frame and the gold image ("weird clipping blue
  and gold"). Root cause: `theme_frame` images are hardcoded by Firefox
  (`browser/themes/shared/browser-shared.css`) to `background-position:
  right top; background-repeat: no-repeat; background-size: auto` — not
  configurable via the manifest at all (only `additional_backgrounds`
  supports alignment/tiling/size keys, which this theme doesn't use).
  `gold-plain.jpg` is 640x360px; in any window wider than that, the image
  sits anchored top-right at native size and the plain `frame` color
  (navy) fills the remaining width to its left — exactly the seam seen,
  at almost exactly `(window width − 640px)` from the left edge. Fixed by
  overriding the `--toolbox-background-size` custom property (also
  CSS-only, not manifest-settable) to `cover` for the header-image layer,
  scoped to `:root[lwtheme-image]` in `browser-doorworks.js`'s
  contrast-override stylesheet rather than patching the shared
  `browser-shared.css` (used by every theme, not just ours). **Confirmed
  fixed by Rohan's Dec 17 rebuild screenshot** — the gold image now spans
  the full toolbox width with no seam, and title-strip text remains
  legible.
  With both of those confirmed, Rohan then gave explicit design feedback
  (not a bug report) on two remaining aspects:
  1. He doesn't want any text-shadow on the title-strip text or icons —
     not the wrong white-glow one, not the "fixed" black one either, just
     none. Removed by overriding `text-shadow: none !important` on
     `:root[lwtheme-image]`, which beats both of `global-shared.css`'s
     shadow rules without touching the (unrelated) color fixes above.
  2. The vertical-tabs sidebar list (the native tabs-as-sidebar launcher
     showing Lobby rows, light-blue background) had unreadable white text.
     Root cause: `tab_background_text` (set white in the fix above
     specifically for frame-region text) isn't scoped to the frame —
     `LightweightThemeManager.sys.mjs` maps it straight onto the general
     `textcolor`/`--lwt-text-color` slot, which unselected `.tab-label`
     text in the vertical-tabs list also inherits. There's no separate
     manifest key for "vertical-tab-list text" vs. "frame-region tab
     text" — one color key, two backgrounds (dark navy frame vs.
     light-blue sidebar) needing opposite text colors. Fixed with a
     scoped override forcing unselected vertical-tab labels to dark navy;
     the selected/active pill was already rendering correctly (a
     separate `--tab-selected-textcolor` slot, untouched by any of this)
     so it's deliberately left alone.
  **Confirmed fixed by Rohan's next screenshot** — shadow gone, sidebar
  text legible.
  That screenshot also surfaced two more rounds of explicit design
  feedback (not bugs):
  3. The badge toolbar button (next to Dashboard/Lobbies) used a bare
     `&#128100;` emoji glyph as its icon, which macOS renders as a
     filled/gradient-looking circle — Rohan wants it flat, matching the
     sidebar's own icon style. Swapped for Firefox's existing flat
     single-path account icon (`chrome://browser/skin/fxa/avatar.svg`,
     `fill="context-fill"`, no gradient) via the standard `image="..."`
     toolbarbutton attribute, which automatically inherits the theme's
     navy `icons`/`toolbar_text` color the same way every other themed
     toolbar icon does — no extra override code needed, unlike the
     color-contrast fixes above.
  4. The vertical-tab-list fix (point 2 above) used dark navy to match
     the top-bar overrides, but Rohan specifically wants the *sidebar's*
     text/icons black, not navy (navy is for the top bar only). Changed
     that rule's color to plain black. Also changed the manifest's
     `sidebar_text` from navy to black — that key drives the *separate*
     native sidebar-launcher document's own icon row
     (gear/history/bookmarks/home at the bottom of the panel), which
     lives in its own document with its own `contentTheme.js` and can't
     be reached by `browser-doorworks.js`'s stylesheet injection at all,
     so this is a genuinely different code path from the vertical-tab-list
     fix even though both read as "the sidebar" visually. (This write-up
     originally claimed the selected/active tab pill was already correct
     and needed no change — see point 5 below for why that was wrong.)
  **Points 3 and 4 confirmed by Rohan's next rebuild screenshot** (after
  a full quit-and-relaunch - a stale already-running process was masking
  earlier rebuilds, not a code problem) - flat badge icon and black
  sidebar text both showed up correctly. That screenshot surfaced one
  more issue:
  5. The selected/active tab's label text *and* its close ("x") button
     icon were white, unreadable against the light-blue selected pill -
     contradicting this doc's earlier claim (point 4) that the selected
     pill was "already rendering black correctly" via a separate color
     slot. Root cause, found directly in
     `browser/themes/shared/tabbrowser/tabs.css`: both the selected
     label's `color` and the close button's `fill` read
     `var(--tab-selected-textcolor)`, which maps to the manifest's
     `tab_text` key - still white, needed for the frame-region
     title-strip text (UPDATE 3 / point 2 above). The exact same
     one-key-two-backgrounds shape as point 2's bug, just on `tab_text`
     instead of `tab_background_text`. Fixed identically: a scoped
     override, this time matching `:is([selected], [multiselected])`
     instead of `:not(...)`, covering `.tab-label`, `.tab-icon-image`,
     and `.tab-close-button` together. **Confirmed fixed by Rohan's
     rebuild screenshot** — selected-tab label and close icon both
     render black and legible now.
  This closes out the Civic theme contrast/style investigation (task
  #153) in full, all points verified by real rebuild screenshots:
  Dashboard/Lobbies button contrast, title-strip text contrast, bad text
  shadows (then no shadow at all), the frame/image seam, vertical-tabs
  sidebar text contrast (unselected and selected rows), the flat badge
  icon, and sidebar text color (black, both the vertical-tab list and the
  native sidebar-launcher's own `sidebar_text`-driven icon row).
- `scripts/sign-extension-manifest.js` — signs the bundled extension's
  manifest for the Check-Code-Signatures feature.
- Test files at repo root: `test-device-link.js`, `test-door-link-mtls.js`,
  `test-door-link-pq.js`, `test-doorworks-lobby-name.js`,
  `test-extension-trust.js`, `test-page-signature.js`.

## Browser chrome — modified upstream files

These are real Firefox/Waterfox files with DoorWorks-specific edits mixed
into otherwise-stock code — the files that need careful diffing on a port,
not a straight copy.

- `browser/base/content/main-popupset.inc.xhtml` — badge panel (shows
  "IDQA as seen by this room" placeholder — scope-corrected Dec 14 per
  Kevin's live demo-call feedback; previously showed enrollment-status
  content that belongs on the Dashboard instead) and the Dashboard panel's
  Registration Authority tile (holds the enrollment-status content moved
  out of the badge panel; stays disabled, waiting on a separate Enrollment
  app).
- `browser/base/content/browser-menubar.inc.xhtml`,
  `browser/base/content/navigator-toolbox.inc.xhtml`,
  `browser/base/content/appmenu-viewcache.inc.xhtml`,
  `browser/base/content/global-scripts.js`,
  `browser/base/jar.mn` — wiring to register and surface the
  DoorWorks scripts/UI above (toggle entry point, script registration,
  toolbar/menu hooks).
- `browser/components/sidebar/browser-sidebar.js`,
  `browser/components/sidebar/jar.mn`,
  `browser/components/sidebar/sidebar-lobbies.html`,
  `browser/components/sidebar/sidebar-lobbies.mjs` — registers Lobbies as
  a real native sidebar tool (not just a toolbar panel).
- `browser/components/moz.build`, `waterfox/browser/moz.build` — build
  registration for the above.
- `waterfox/browser/app/profile/06-doorworks.js` — DoorWorks-specific
  default preferences (the `allowedHttpsHosts` dev-pref lives here, among
  others).
- `waterfox/browser/branding/locales/en-US/brand.ftl`,
  `.../brand.properties` — DoorWorks branding strings.

## Locale rename sweep (Tab → Lobby)

~40+ files under `browser/locales/en-US/browser/*.ftl` (full list in
`DOORWORKS-CHANGES.md`'s source commit, `040b4064b9c4` and related) —
mechanical rename of user-facing "Tab" terminology to "Lobby" across the
UI. Internal identifiers, code comments, and keyboard-shortcut names
(e.g. "Ctrl+Tab") were deliberately left untouched since they aren't
user-facing. This is the single largest file-count change in the whole
DoorWorks diff, but the least architecturally significant — a straight
mechanical find-and-replace, verifiable by diffing against stock
upstream `.ftl` strings.

## Removed / disabled from stock Waterfox under the DoorWorks toggle

Not separate files, but behavior removed via `browser-doorworks.js` and
the chrome `.inc.xhtml` files above: urlbar, tabs strip, back/forward
navigation, bookmarks toolbar — all hidden specifically when the
DoorWorks UX toggle is on; default Waterfox browsing is unaffected when
the toggle is off.

## What's explicitly NOT done yet (do not assume these exist on a port)

- No real `content_scripts` manifest registration injecting
  `doorworks-page-signature.js` into live pages — no signed Lobby page
  exists yet to inject it into.
- No mTLS "Credentials Issued?" enforcement — an earlier decision
  primitive was built then deliberately removed (`464ab2a02ea2`) per
  Kevin's correction that this isn't needed at the app level the way it
  was originally scoped.
- "Design the Lobby" is still a placeholder notice (`c13b5114fb6b`) naming
  the Door entered — real Lobby UI is gated on Kevin's Signature-form
  redlines and signed Lobby code existing.
- Password vault is not yet integrated into the browser itself — still
  reached via the separate keeweb-connect extension channel (in progress,
  see task #154).

---

*Maintained manually. Update when a DoorWorks-labeled commit lands that
isn't already reflected above — check with
`git log --oneline --grep=doorworks -i` against this file's "35 commits"
baseline (Dec 2026).*
