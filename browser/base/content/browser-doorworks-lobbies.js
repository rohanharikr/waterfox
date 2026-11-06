/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks Lobbies demo UI (2026-11-05): a minimal, intentionally
// unpolished panel over the DoorWorksLobbies.sys.mjs backend
// (browser/components/doorworks/DoorWorksLobbies.sys.mjs), built to make
// the Lobbies concept clickable for a demo without waiting on the real
// vertical-tab-styled sidebar or real door-link pages. Loaded as a plain
// global script via global-scripts.js, same pattern as
// browser-doorworks.js - see that file's header comment for why (no
// jar.mn/moz.build component needed for a plain script, only for
// resource://-style modules like the .sys.mjs backend this imports).
//
// var, not const, for the same loadSubScript-scoping reason as
// DoorWorksUI in browser-doorworks.js.
var DoorWorksLobbiesUI = {
    _module: null,

    async getModule() {
        if (!this._module) {
            ({ DoorWorksLobbies: this._module } = ChromeUtils.importESModule(
                'moz-src:///browser/components/doorworks/DoorWorksLobbies.sys.mjs'
            ));
        }
        return this._module;
    },

    // Clears and refills the two list vboxes from the real backend data.
    // Called every time the panel opens, so it's always showing current
    // state - no caching, no diffing, this is demo code, not a
    // performance-sensitive hot path.
    async render() {
        const lobbies = await this.getModule();
        const pinnedList = document.getElementById('doorworks-lobbies-pinned-list');
        const otherList = document.getElementById('doorworks-lobbies-other-list');
        if (!pinnedList || !otherList) {
            return;
        }

        const [pinned, other] = await Promise.all([lobbies.listPinned(), lobbies.listOther()]);

        this._renderList(pinnedList, pinned, {
            emptyText: 'No pinned lobbies yet',
            actionLabel: 'Unpin',
            action: guid => lobbies.unpin(guid)
        });
        this._renderList(otherList, other, {
            emptyText: 'No lobbies yet',
            actionLabel: 'Pin',
            action: guid => lobbies.pin(guid)
        });
    },

    _renderList(container, entries, { emptyText, actionLabel, action }) {
        while (container.firstChild) {
            container.firstChild.remove();
        }

        if (!entries.length) {
            const empty = document.createXULElement('label');
            empty.setAttribute('value', emptyText);
            empty.style.opacity = '0.6';
            empty.style.paddingInlineStart = '8px';
            container.appendChild(empty);
            return;
        }

        for (const entry of entries) {
            const row = document.createXULElement('hbox');
            row.setAttribute('align', 'center');

            const navigateButton = document.createXULElement('toolbarbutton');
            navigateButton.setAttribute('class', 'subviewbutton');
            navigateButton.setAttribute('label', entry.title);
            navigateButton.setAttribute('flex', '1');
            navigateButton.setAttribute('crop', 'end');
            navigateButton.addEventListener('command', () => this.navigateTo(entry));

            const actionButton = document.createXULElement('toolbarbutton');
            actionButton.setAttribute('class', 'subviewbutton');
            actionButton.setAttribute('label', actionLabel);
            actionButton.addEventListener('command', async () => {
                await action(entry.guid);
                this.render();
            });

            row.appendChild(navigateButton);
            row.appendChild(actionButton);
            container.appendChild(row);
        }
    },

    // Navigates the active tab's current browser in place to the
    // lobby's URL - this is what "one active lobby, navigated in place,
    // not a real multi-tab stack" means in practice. If the entry came
    // from Other Lobbies, promote it back to the top (a revisit);
    // pinned entries don't move.
    async navigateTo(entry) {
        gBrowser.selectedBrowser.fixupAndLoadURIString(entry.url, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
        });
        const lobbies = await this.getModule();
        await lobbies.addOrPromoteOther(entry.url, entry.title);
        this.render();
    },

    // Demo/dev convenience only (see panel markup comment) - adds the
    // current page as a new Other Lobby, standing in for a real
    // door-link click until those exist.
    async seedCurrentPage() {
        const lobbies = await this.getModule();
        const browser = gBrowser.selectedBrowser;
        await lobbies.addOrPromoteOther(browser.currentURI.spec, browser.contentTitle || browser.currentURI.spec);
        this.render();
    },

    init() {
        const wire = () => {
            const panel = document.getElementById('doorworks-lobbies-panel');
            const button = document.getElementById('doorworks-lobbies-button');
            const seedButton = document.getElementById('doorworks-lobbies-seed-current-page');
            if (!panel || !button) {
                return;
            }
            button.addEventListener('command', () => {
                panel.openPopup(button, 'bottomright topright');
            });
            panel.addEventListener('popupshowing', () => this.render());
            if (seedButton) {
                seedButton.addEventListener('command', () => this.seedCurrentPage());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wire, { once: true });
        } else {
            wire();
        }
    }
};

DoorWorksLobbiesUI.init();
