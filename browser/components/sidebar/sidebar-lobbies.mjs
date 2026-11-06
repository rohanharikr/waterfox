/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks Lobbies, as a real sidebar tool (2026-11-06) - registered the
// same way "bookmarks"/"syncedtabs"/"history" are (see browser-sidebar.js's
// generateSidebarsMap and toolsNameMap, and "lobbies" added to the
// sidebar.main.tools pref in 06-doorworks.js), so it shows in the native
// vertical-tabs launcher bar with the same visual chrome as everything
// else there, rather than being a separate toolbar button + arrow panel
// (the earlier demo UI in browser-doorworks-lobbies.js, which this
// doesn't replace yet - see that file's header comment for why).
//
// This is a thin Lit wrapper around the same DoorWorksLobbies.sys.mjs
// backend the demo panel already uses - list/pin/unpin/navigate, nothing
// new on the data side. Deliberately NOT modeled on sidebar-bookmarks.mjs's
// full complexity (search, drag-and-drop, context menus, Places-tree
// multi-select) - this is a first visual-integration slice, matching the
// native sidebar's chrome (sidebar-panel-header, moz-card-style rows)
// without attempting its full interaction surface yet.

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
    DoorWorksLobbies: "moz-src:///browser/components/doorworks/DoorWorksLobbies.sys.mjs"
});

import { html } from "chrome://global/content/vendor/lit.all.mjs";
// eslint-disable-next-line import/no-unassigned-import
import "chrome://browser/content/sidebar/sidebar-panel-header.mjs";

import { SidebarPage } from "./sidebar-page.mjs";

class SidebarLobbies extends SidebarPage {
    static properties = {
        pinned: { type: Array },
        other: { type: Array }
    };

    constructor() {
        super();
        this.pinned = [];
        this.other = [];
    }

    connectedCallback() {
        super.connectedCallback();
        this.refresh();
    }

    async refresh() {
        const [pinned, other] = await Promise.all([
            lazy.DoorWorksLobbies.listPinned(),
            lazy.DoorWorksLobbies.listOther()
        ]);
        this.pinned = pinned;
        this.other = other;
    }

    navigateTo(entry) {
        this.topWindow.gBrowser.selectedBrowser.fixupAndLoadURIString(entry.url, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
        });
        lazy.DoorWorksLobbies.addOrPromoteOther(entry.url, entry.title).then(() => this.refresh());
    }

    async pin(entry) {
        await lazy.DoorWorksLobbies.pin(entry.guid);
        this.refresh();
    }

    async unpin(entry) {
        await lazy.DoorWorksLobbies.unpin(entry.guid);
        this.refresh();
    }

    async remove(entry) {
        await lazy.DoorWorksLobbies.remove(entry.guid);
        this.refresh();
    }

    rowTemplate(entry, { pinAction, pinLabel }) {
        return html`
            <div class="lobby-row" style="display:flex;align-items:center;padding:4px 8px;">
                <span
                    class="lobby-row-title text-truncated-ellipsis"
                    style="flex:1;cursor:pointer;"
                    @click=${() => this.navigateTo(entry)}
                >${entry.title}</span>
                <button
                    class="subviewbutton"
                    @click=${() => pinAction(entry)}
                >${pinLabel}</button>
                <button
                    class="subviewbutton"
                    @click=${() => this.remove(entry)}
                >Remove</button>
            </div>
        `;
    }

    render() {
        return html`
            <div class="sidebar-panel">
                <sidebar-panel-header heading="Lobbies" view="viewLobbiesSidebar">
                </sidebar-panel-header>
                <div class="sidebar-panel-scrollable-content">
                    <h4 style="padding-inline:8px;">Pinned Lobbies</h4>
                    ${this.pinned.length
                        ? this.pinned.map(entry =>
                              this.rowTemplate(entry, {
                                  pinAction: e => this.unpin(e),
                                  pinLabel: "Unpin"
                              })
                          )
                        : html`<div style="padding-inline:8px;opacity:0.6;">No pinned lobbies yet</div>`}
                    <h4 style="padding-inline:8px;">Other Lobbies</h4>
                    ${this.other.length
                        ? this.other.map(entry =>
                              this.rowTemplate(entry, {
                                  pinAction: e => this.pin(e),
                                  pinLabel: "Pin"
                              })
                          )
                        : html`<div style="padding-inline:8px;opacity:0.6;">No lobbies yet</div>`}
                </div>
            </div>
        `;
    }
}

customElements.define("sidebar-lobbies", SidebarLobbies);
