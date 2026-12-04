/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
    PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs"
});

/**
 * Backend prototype for DoorWorks "Lobbies" (2026-11-04), per Kevin's
 * correction to the original vertical-tabs-based approach (his
 * 2026-11-02 email, "DoorWorks App and Roadster Browser" thread):
 *
 * Lobbies are NOT Firefox tabs and NOT regular bookmarks, kept separate
 * from both so a DoorWorks user's lobby list never mixes with their real
 * browsing tabs/bookmarks (or vice versa). They're closer to a hybrid:
 * one "active lobby" (a single, persistent content area that gets
 * navigated in place - not a real multi-tab stack, since clicking a
 * previously-visited lobby "opens in the active Lobby tab, replacing the
 * Lobby that was there before"), plus two ordered, reorderable,
 * removable lists - Pinned Lobbies and Other Lobbies - which behave like
 * bookmarks, not like History (Kevin explicitly wasn't sure History/
 * session-tracking fit, since those are chronological-only, not
 * reorderable/removable the way bookmarks are).
 *
 * This module is ONLY the backend data layer - creating/finding the two
 * folders and the list/add/pin/unpin/remove operations on them. No UI
 * wiring yet (no sidebar component, no click handlers, no vertical-tab-
 * style rendering) - this is deliberately scoped as a backend prototype
 * to verify against the real Places API first, per Kevin's ask in the
 * 2026-11-02 engineering meeting to research this before implementing
 * more UI ("Don't implement a new system yet. Just research it and
 * recommend an approach").
 *
 * Storage choice: two regular bookmark folders, nested under Other
 * Bookmarks (PlacesUtils.bookmarks.unfiledGuid) rather than as new
 * top-level roots - Places' bookmarks backend hard-codes exactly four
 * root folders (Toolbar/Menu/Other/Mobile; see Bookmarks.sys.mjs's
 * moveToFolder(), which explicitly throws "Cannot move bookmarks into
 * root" for anything parented directly at the Places root), so a fifth
 * root isn't an option without patching that backend directly - a much
 * bigger, riskier change than this feature needs. Nesting two ordinary
 * folders under Other Bookmarks is fully supported by the public API,
 * and since this module always references them by their own stored GUID
 * rather than by enumerating "all top-level folders", they don't surface
 * in the normal Bookmarks Toolbar/Menu - which is what "hidden" means in
 * practice here. They ARE still visible to someone who manually opens
 * the Library window and drills into Other Bookmarks - true invisibility
 * would need deeper backend changes; not attempted, and may not even be
 * necessary for what this is for.
 *
 * GUIDs are cached in prefs (set once, on first creation) so every
 * operation isn't a search - but each read verifies the cached GUID
 * still resolves to a real folder before trusting it, and falls back to
 * searching Other Bookmarks by title, then finally creating fresh, so a
 * corrupted/cleared pref can't silently orphan an existing folder full
 * of a user's actual lobbies.
 *
 * Not yet handled, open questions for the real UI work later:
 *  - Drag-to-reorder within a list (this module only supports moving an
 *    item to the very top or bottom of a list, which is all pin/unpin/
 *    promote-on-revisit need - arbitrary mid-list reordering needs a
 *    move(guid, newIndex) this doesn't have yet).
 *  - What exactly "the active lobby" is wired to (which real gBrowser
 *    tab/browser it navigates) - that's UI-layer wiring, not this
 *    module's job.
 *  - De-duplication by URL assumes an exact string match; doesn't
 *    normalize trailing slashes, query-string ordering, etc.
 */

const PinnedFolderTitle = "DoorWorks Pinned Lobbies";
const OtherFolderTitle = "DoorWorks Other Lobbies";
const PinnedFolderGuidPref = "browser.doorworks.lobbies.pinnedFolderGuid";
const OtherFolderGuidPref = "browser.doorworks.lobbies.otherFolderGuid";

// Resolves (and creates if needed) one of the two DoorWorks lobby
// folders, nested under Other Bookmarks. See the module header for why
// this re-verifies the cached pref GUID rather than trusting it blindly.
async function ensureFolder(guidPref, title) {
    const cachedGuid = Services.prefs.getCharPref(guidPref, "");
    if (cachedGuid) {
        try {
            const existing = await lazy.PlacesUtils.bookmarks.fetch(cachedGuid);
            if (existing && existing.type === lazy.PlacesUtils.bookmarks.TYPE_FOLDER) {
                return cachedGuid;
            }
        } catch (e) {
            // Cached guid no longer resolves - fall through to search/create.
        }
    }

    // The cached guid was missing/stale - look for an existing folder
    // with the right title under Other Bookmarks before creating a new
    // one, so a lost pref doesn't orphan a folder full of real lobbies.
    const otherBookmarksTree = await lazy.PlacesUtils.promiseBookmarksTree(
        lazy.PlacesUtils.bookmarks.unfiledGuid
    );
    const children = otherBookmarksTree.children || [];
    const found = children.find(
        child => child.type === "text/x-moz-place-container" && child.title === title
    );
    if (found) {
        Services.prefs.setCharPref(guidPref, found.guid);
        return found.guid;
    }

    const created = await lazy.PlacesUtils.bookmarks.insert({
        type: lazy.PlacesUtils.bookmarks.TYPE_FOLDER,
        parentGuid: lazy.PlacesUtils.bookmarks.unfiledGuid,
        title
    });
    Services.prefs.setCharPref(guidPref, created.guid);
    return created.guid;
}

// Lists a folder's children in display order (promiseBookmarksTree
// already returns them index-ordered), mapped to the plain shape the
// eventual sidebar UI would actually want.
async function listFolder(guid) {
    const tree = await lazy.PlacesUtils.promiseBookmarksTree(guid);
    const children = tree.children || [];
    return children
        .filter(child => child.type === "text/x-moz-place")
        .map(child => ({
            guid: child.guid,
            url: child.uri,
            title: child.title || child.uri
        }));
}

const DoorWorksLobbies = {
    async pinnedFolderGuid() {
        return ensureFolder(PinnedFolderGuidPref, PinnedFolderTitle);
    },

    async otherFolderGuid() {
        return ensureFolder(OtherFolderGuidPref, OtherFolderTitle);
    },

    async listPinned() {
        return listFolder(await this.pinnedFolderGuid());
    },

    async listOther() {
        return listFolder(await this.otherFolderGuid());
    },

    /**
     * Records a visit to a lobby: if that URL is already in Other
     * Lobbies, moves it to the top (index 0); otherwise inserts it as a
     * new entry at the top. Matches Kevin's description: "If it's in
     * the Other Lobbies, move it to the top of the Other Lobbies."
     * Does NOT touch Pinned Lobbies - a pinned lobby being revisited
     * doesn't need to move anywhere, it's already reachable.
     *
     * BUG FOUND 2026-12-04, during an unrelated exploratory review: that
     * last sentence described intended behavior this function didn't
     * actually have. The only two cases handled were "already in Other"
     * (move to top) and "not found anywhere" (insert new) - there was no
     * check for "already in Pinned", so revisiting a pinned lobby fell
     * into the insert-new branch and created a second, duplicate
     * bookmark for the same URL in Other Lobbies, sitting right alongside
     * the real pinned one. This is directly reachable through the
     * already-wired UI: browser-doorworks-lobbies.js's navigateTo() calls
     * addOrPromoteOther() unconditionally for every row click, pinned or
     * not (its own comment says "pinned entries don't move", same
     * assumption this function's header made, but neither place actually
     * checked). Fixed by checking the pinned folder first and returning
     * early - a no-op, matching the documented behavior - rather than
     * falling through to a fresh insert.
     */
    async addOrPromoteOther(url, title) {
        const [otherGuid, pinnedGuid] = await Promise.all([
            this.otherFolderGuid(),
            this.pinnedFolderGuid()
        ]);
        const existing = await lazy.PlacesUtils.bookmarks.fetch({ url });
        if (existing && existing.parentGuid === pinnedGuid) {
            // Already pinned - leave it exactly where it is.
            return existing.guid;
        }
        if (existing && existing.parentGuid === otherGuid) {
            await lazy.PlacesUtils.bookmarks.update({
                guid: existing.guid,
                parentGuid: otherGuid,
                index: 0
            });
            return existing.guid;
        }
        const created = await lazy.PlacesUtils.bookmarks.insert({
            type: lazy.PlacesUtils.bookmarks.TYPE_BOOKMARK,
            parentGuid: otherGuid,
            url,
            title: title || url,
            index: 0
        });
        return created.guid;
    },

    /**
     * Pin a lobby: move it from Other Lobbies to the BOTTOM of Pinned
     * Lobbies (Kevin: "the moved Lobby should go to the bottom of the
     * Pinned Lobbies ... When they are moved").
     */
    async pin(guid) {
        const pinnedGuid = await this.pinnedFolderGuid();
        await lazy.PlacesUtils.bookmarks.update({
            guid,
            parentGuid: pinnedGuid,
            index: lazy.PlacesUtils.bookmarks.DEFAULT_INDEX // appends = bottom
        });
    },

    /**
     * Unpin a lobby: move it from Pinned Lobbies to the TOP of Other
     * Lobbies (Kevin: "... or the top of the Other Lobbies").
     */
    async unpin(guid) {
        const otherGuid = await this.otherFolderGuid();
        await lazy.PlacesUtils.bookmarks.update({
            guid,
            parentGuid: otherGuid,
            index: 0
        });
    },

    /**
     * Removes a lobby entirely (the "X" interaction) - works regardless
     * of which of the two lists it's currently in.
     */
    async remove(guid) {
        await lazy.PlacesUtils.bookmarks.remove(guid);
    }
};

export { DoorWorksLobbies };
