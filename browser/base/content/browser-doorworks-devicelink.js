/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks second-device enrollment UI (2026-11-30): the "new device"
// half of the flow agreed with Kevin (Nov 24 email) - generate a key pair
// on this device, show its QR code and 6-digit confirm code so a device
// that already holds the Foundational ID Pair can scan and approve it.
// The logic itself (DoorWorksDeviceLink.sys.mjs) was ported and tested
// against real certificates earlier; this is the first UI in front of it.
//
// Deliberately NOT built here, same honesty-over-appearance approach as
// browser-doorworks-lobbies.js's notifyAccessDecision placeholder:
//  - Scanning/approving a QR from THIS browser (the "first device" half
//    of the flow) - that needs a camera-access UI, a separate, larger
//    task of its own.
//  - Actually sending the approved request to a CA and getting a
//    certificate back - no such Vital Records/CA endpoint exists yet.
// So this only generates the key pair and displays the request; nothing
// after that is wired up, and the panel says so.
//
// Same var-not-const scoping reason as DoorWorksUI/DoorWorksLobbiesUI in
// the sibling browser-doorworks*.js files - this is loaded via
// Services.scriptloader.loadSubScript (see global-scripts.js).
var DoorWorksDeviceLinkUI = {
    // Kept only for this browser session, in memory - there's no
    // persistence yet, and no CA to hand the matching CSR to, so there's
    // nothing durable to keep this for beyond letting the person see the
    // QR they just generated again without regenerating (changing the
    // key would invalidate a code already shown/scanned).
    _pending: null, // { privateKey, link }

    async _module() {
        if (!this._deviceLink) {
            ({ DoorWorksDeviceLink: this._deviceLink } = ChromeUtils.importESModule(
                'moz-src:///browser/components/doorworks/DoorWorksDeviceLink.sys.mjs'
            ));
        }
        return this._deviceLink;
    },

    async _qrCodeGenerator() {
        if (!this._QRCodeWorkerCtor) {
            ({ QRCodeWorker: this._QRCodeWorkerCtor } = ChromeUtils.importESModule(
                'moz-src:///browser/components/qrcode/QRCodeWorker.sys.mjs'
            ));
        }
        return this._QRCodeWorkerCtor;
    },

    _showError(message) {
        const errorLabel = document.getElementById('doorworks-devicelink-error');
        const result = document.getElementById('doorworks-devicelink-result');
        if (errorLabel) {
            errorLabel.textContent = message;
            errorLabel.hidden = !message;
        }
        if (result) {
            result.hidden = true;
        }
    },

    // Generates a fresh EC P-256 key pair for this device, builds the
    // link request via DoorWorksDeviceLink.createLinkRequest(), renders
    // its QR code (no Firefox-logo overlay - this isn't a Firefox share
    // link, a logo in the middle would just be noise on a code meant for
    // a different app's scanner), and shows the confirm code.
    async generate() {
        this._showError(null);
        const nameInput = document.getElementById('doorworks-devicelink-name-input');
        const name = (nameInput && nameInput.value || '').trim();
        if (!/^[A-Za-z0-9._-]{1,32}$/.test(name)) {
            this._showError('Device name: 1-32 letters, digits, . _ -');
            return;
        }

        let deviceLink;
        try {
            deviceLink = await this._module();
        } catch (e) {
            console.error('DoorWorks: failed to load DoorWorksDeviceLink module', e);
            this._showError('Could not load the device-link module.');
            return;
        }

        let keyPair;
        try {
            keyPair = await crypto.subtle.generateKey(
                { name: 'ECDSA', namedCurve: 'P-256' },
                true, // extractable - this device needs to use the private key later to sign the CSR
                ['sign']
            );
        } catch (e) {
            console.error('DoorWorks: key generation failed', e);
            this._showError('Could not generate a key pair on this device.');
            return;
        }

        let link;
        try {
            const spkiDer = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
            link = await deviceLink.createLinkRequest({ spkiDer, name });
        } catch (e) {
            console.error('DoorWorks: createLinkRequest failed', e);
            this._showError(e.message || 'Could not build the device-link request.');
            return;
        }

        this._pending = { privateKey: keyPair.privateKey, link };

        let qrDataUri;
        const QRCodeWorker = await this._qrCodeGenerator();
        const worker = new QRCodeWorker();
        try {
            qrDataUri = await worker.generateFullQRCode(link.qr, false /* no logo */);
        } catch (e) {
            console.error('DoorWorks: QR generation failed', e);
            this._showError('Could not render the QR code.');
            return;
        } finally {
            // Same best-effort shutdown as QRCodeGenerator.sys.mjs's
            // generateQRCode() - matched rather than assumed, since
            // terminate()'s return shape isn't otherwise documented here.
            try {
                await worker.terminate();
            } catch (e) {
                console.error('DoorWorks: failed to terminate QR worker', e);
            }
        }

        const image = document.getElementById('doorworks-devicelink-qr-image');
        const confirmLabel = document.getElementById('doorworks-devicelink-confirm-code');
        const result = document.getElementById('doorworks-devicelink-result');
        if (image) {
            image.src = qrDataUri;
        }
        if (confirmLabel) {
            confirmLabel.textContent = link.confirmCode;
        }
        if (result) {
            result.hidden = false;
        }
    },

    init() {
        const wire = () => {
            const openButton = document.getElementById('doorworks-devicelink-open-button');
            const badgePanel = document.getElementById('doorworks-badge-panel');
            const devicelinkPanel = document.getElementById('doorworks-devicelink-panel');
            const generateButton = document.getElementById('doorworks-devicelink-generate-button');
            if (openButton && badgePanel && devicelinkPanel) {
                openButton.addEventListener('command', () => {
                    badgePanel.hidePopup();
                    devicelinkPanel.openPopup(openButton, 'bottomright topright');
                });
            }
            if (generateButton) {
                generateButton.addEventListener('command', () => this.generate());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wire, { once: true });
        } else {
            wire();
        }
    }
};

DoorWorksDeviceLinkUI.init();
