# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# In left-to-right languages this should use "Right" and in right-to-left languages this should use "Left" to indicate the direction a new tab will open.
tab-context-new-tab-open =
    .label = New Lobby to Right
    .accesskey = w
tab-context-new-tab-open-vertical =
    .label = New Lobby Below
    .accesskey = w
tab-context-new-group =
    .label = New Group
    .accesskey = G
reload-tab =
    .label = Reload Lobby
    .accesskey = R
reload-tab2 =
    .label = Reload
    .accesskey = R
select-all-tabs =
    .label = Select All Lobbies
    .accesskey = S
tab-context-play-tab =
    .label = Play Lobby
    .accesskey = l
tab-context-play-tabs =
    .label = Play Lobbies
    .accesskey = y
duplicate-tab =
    .label = Duplicate Lobby
    .accesskey = D
duplicate-tab2 =
    .label = Duplicate
    .accesskey = D
duplicate-tabs =
    .label = Duplicate Lobbies
    .accesskey = D
duplicate-tabs2 =
    .label = Duplicate
    .accesskey = D
# The following string is displayed on a menuitem that will close the tabs from the start of the tabstrip to the currently targeted tab (excluding the currently targeted and any other selected tabs).
# In left-to-right languages this should use "Left" and in right-to-left languages this should use "Right".
close-tabs-to-the-start =
    .label = Close Lobbies to Left
    .accesskey = l
close-tabs-to-the-start-vertical =
    .label = Close Lobbies Above
    .accesskey = l
# The following string is displayed on a menuitem that will close the tabs from the end of the tabstrip to the currently targeted tab (excluding the currently targeted and any other selected tabs).
# In left-to-right languages this should use "Right" and in right-to-left languages this should use "Left".
close-tabs-to-the-end =
    .label = Close Lobbies to Right
    .accesskey = i
close-tabs-to-the-end-vertical =
    .label = Close Lobbies Below
    .accesskey = i
close-other-tabs =
    .label = Close Other Lobbies
    .accesskey = o

## Variables:
##  $tabCount (Number): the number of tabs that are affected by the action.

tab-context-unload-n-tabs =
    .label =
        { $tabCount ->
            [1] Unload Lobby
           *[other] Unload { $tabCount } Lobbies
        }
    .accesskey = U

# Context menu option, alternate label for unloading the content of 1 or more tabs to reduce memory usage
tab-context-unload-tabs =
    .label = Unload
    .accesskey = U
reload-tabs =
    .label = Reload Lobbies
    .accesskey = R
pin-tab =
    .label = Pin Lobby
    .accesskey = P
tab-context-pin-tab2 =
    .label = Pin
    .accesskey = P
unpin-tab =
    .label = Unpin Lobby
    .accesskey = p
tab-context-unpin-tab2 =
    .label = Unpin
    .accesskey = p
pin-selected-tabs =
    .label = Pin Lobbies
    .accesskey = P
unpin-selected-tabs =
    .label = Unpin Lobbies
    .accesskey = p
bookmark-selected-tabs =
    .label = Bookmark Lobbies…
    .accesskey = B
tab-context-bookmark-tab =
    .label = Bookmark Lobby…
    .accesskey = B
tab-context-bookmark-tab2 =
    .label = Bookmark
    .accesskey = B
tab-context-open-in-new-container-tab =
    .label = Open in New Container Lobby
    .accesskey = e
tab-context-open-in-new-container-tab2 =
    .label = Open in a New Container Lobby
    .accesskey = e
move-to-start =
    .label = Move to Start
    .accesskey = S
move-to-end =
    .label = Move to End
    .accesskey = E
move-to-new-window =
    .label = Move to New Window
    .accesskey = W
# Variables
#  $profileName (string): The name of the profile to move tab to
move-to-new-profile =
    .label = Move to { $profileName }
tab-context-close-multiple-tabs =
    .label = Close Multiple Lobbies
    .accesskey = M
tab-context-close-multiple-tabs2 =
    .label = Close Multiple
    .accesskey = M
tab-context-close-duplicate-tabs =
    .label = Close Duplicate Lobbies
    .accesskey = x
tab-context-close-duplicate-tabs2 =
    .label = Close Duplicates of This Lobby
    .accesskey = x
tab-context-share-url =
    .label = Share
    .accesskey = h

## Variables:
##  $tabCount (Number): the number of tabs that are affected by the action.

tab-context-reopen-closed-tabs =
    .label =
        { $tabCount ->
            [1] Reopen Closed Lobby
           *[other] Reopen Closed Lobbies
        }
    .accesskey = o
tab-context-close-n-tabs =
    .label =
        { $tabCount ->
            [1] Close Lobby
           *[other] Close { $tabCount } Lobbies
        }
    .accesskey = C
tab-context-close-n-tabs2 =
    .label =
        { $tabCount ->
            [1] Close
           *[other] Close { $tabCount } Lobbies
        }
    .accesskey = C
tab-context-move-tabs =
    .label =
        { $tabCount ->
            [1] Move Lobby
           *[other] Move Lobbies
        }
    .accesskey = v

# Context menu option, highlighting this shows a submenu of potential destinations to move one or more tabs to (tab groups, windows, profiles, start, end, etc.)
tab-context-move-tabs2 =
    .label =
        { $tabCount ->
            [1] Move Lobby to
           *[other] Move { $tabCount } Lobbies to
        }
    .accesskey = v

# Context menu option, highlighting this shows a submenu of potential destinations to move two tabs of a split view together to (tab groups, windows, profiles, start, end, etc.)
tab-context-move-split-view =
    .label = Move Split View to
    .accesskey = v

# The following string intentionally omits the word "Tab" from the singular and includes it in the plural.
tab-context-send-to-device =
    .label =
        { $tabCount ->
            [1] Send to Device
           *[other] Send { $tabCount } Lobbies to Device
        }
    .accesskey = n
tab-context-send-to-device2 =
    .label = Send to Your Devices
    .accesskey = n
# The following string intentionally omits the word "Tab" from the singular and includes it in the plural.
tab-context-send-to-mobile =
    .label =
        { $tabCount ->
            [1] Send to Mobile
           *[other] Send { $tabCount } Lobbies to Mobile
        }
    .accesskey = n

# Verb: share a collection of selected tabs as a link
tab-context-share-selected-tabs =
    .label = Create Shareable Link
    .accesskey = a
