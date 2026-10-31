# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Firefox and Mozilla Brand
##
## Firefox and Mozilla must be treated as a brand.
##
## They cannot be:
## - Transliterated.
## - Translated.
##
## Declension should be avoided where possible, leaving the original
## brand unaltered in prominent UI positions.
##
## For further details, consult:
## https://mozilla-l10n.github.io/styleguides/mozilla_general/#brands-copyright-and-trademark

# DoorWorks rename (2026-10-27 spec, "Rename to DoorWorks" annotation on the
# left-sidebar mockup): only the in-UI display strings below are changed -
# window titles, menu text, the About dialog, anything sourced from these
# Fluent terms. Deliberately NOT touched: MOZ_APP_VENDOR/MOZ_APP_BASENAME
# (set at the build-config level, not here) - those control the actual
# profile directory path Firefox uses on disk. Changing them would make
# this build start using a brand-new, empty profile instead of the one
# already in use for testing (NSS certs, vault state, prefs, all of it) -
# a much bigger, riskier change than a name on screen, left alone here.
-brand-shorter-name = DoorWorks
-brand-short-name = DoorWorks
-brand-shortcut-name = DoorWorks
-brand-full-name = DoorWorks
# This brand name can be used in messages where the product name needs to
# remain unchanged across different versions (Nightly, Beta, etc.).
-brand-product-name = DoorWorks
-vendor-short-name = BrowserWorks
trademarkInfo = DoorWorks is built on Waterfox. Waterfox and the Waterfox logos are trademarks of BrowserWorks.
