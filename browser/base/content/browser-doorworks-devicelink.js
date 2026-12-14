/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DoorWorks second-device enrollment UI (2026-11-30): both halves of the
// flow agreed with Kevin (Nov 24 email) now have a panel.
//  - "New device": generate a key pair here, show its QR code and
//    6-digit confirm code so a device that already holds the
//    Foundational ID Pair can scan and approve it.
//  - "First device" (added same day, after scoping showed the camera
//    side alone was buildable): read a camera frame, decode any QR in
//    it, and show the scanned request's name and confirm code via
//    DoorWorksDeviceLink.parseLinkRequest().
// The logic itself (DoorWorksDeviceLink.sys.mjs) was ported and tested
// against real certificates earlier; this is the UI in front of it.
//
// Deliberately NOT built here, same honesty-over-appearance approach as
// browser-doorworks-lobbies.js's notifyAccessDecision placeholder:
//  - Actually approving a scanned request - that means signing with the
//    Foundational ID Pair's private key, and this browser has no
//    certificate-store/PSM integration at all yet to reach it. That's
//    its own, more foundational task, not a UI gap. So the scan panel
//    has no "Approve" button; it only reads and displays.
//  - Actually sending an approved request to a CA and getting a
//    certificate back - no such Vital Records/CA endpoint exists yet.
// Both panels say so in their own copy rather than looking finished.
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
            // Anchor to the toolbar badge button itself (#doorworks-badge-button,
            // navigator-toolbox.inc.xhtml), not to openButton/scanOpenButton -
            // both of those live *inside* badgePanel, and badgePanel.hidePopup()
            // is called on the line right before openPopup() runs. Once that
            // panel starts closing, its own child buttons' layout frames go
            // away, leaving openPopup() nothing stable to anchor against, so it
            // silently fails to open at all (found 2026-12-11 screenshotting
            // this against Rohan's build - "nothing happens" on click, not the
            // deliberate no-Approve-button limitation described above, a real
            // bug). The toolbar button stays visible/anchorable regardless of
            // the badge panel's own open/closed state.
            const badgeButton = document.getElementById('doorworks-badge-button');
            if (openButton && badgePanel && devicelinkPanel && badgeButton) {
                openButton.addEventListener('command', () => {
                    badgePanel.hidePopup();
                    devicelinkPanel.openPopup(badgeButton, 'bottomright topright');
                });
            }
            if (generateButton) {
                generateButton.addEventListener('command', () => this.generate());
            }

            const scanOpenButton = document.getElementById('doorworks-devicelink-scan-open-button');
            const scanPanel = document.getElementById('doorworks-devicelink-scan-panel');
            const scanCancelButton = document.getElementById('doorworks-devicelink-scan-cancel-button');
            if (scanOpenButton && badgePanel && scanPanel && badgeButton) {
                scanOpenButton.addEventListener('command', () => {
                    badgePanel.hidePopup();
                    scanPanel.openPopup(badgeButton, 'bottomright topright');
                });
                // Camera must stop the moment the panel isn't visible, not
                // just on an explicit Cancel click - covers Esc, clicking
                // outside the panel, switching tabs/windows, etc.
                scanPanel.addEventListener('popuphidden', () => this.stopScan());
                scanPanel.addEventListener('popupshown', () => this.startScan());
            }
            if (scanCancelButton && scanPanel) {
                scanCancelButton.addEventListener('command', () => scanPanel.hidePopup());
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wire, { once: true });
        } else {
            wire();
        }
    },

    // --- "First device" half: read a camera frame, decode a QR code in
    // it, parse it as a device-link request, and show what it says.
    // Deliberately stops there - see the header comment at the top of
    // this file for why there's no "Approve" here.

    _scanStream: null,
    _scanTimer: null,
    _qrDecoderScope: null, // isolated scope the vendored decoder is loaded into

    _qrDecoderCtor() {
        if (!this._qrDecoderScope) {
            this._qrDecoderScope = {};
            Services.scriptloader.loadSubScript(
                'chrome://browser/content/doorworks-vendor-qrcode.js',
                this._qrDecoderScope
            );
        }
        return this._qrDecoderScope.qrcode;
    },

    _showScanError(message) {
        const errorLabel = document.getElementById('doorworks-devicelink-scan-error');
        const result = document.getElementById('doorworks-devicelink-scan-result');
        const status = document.getElementById('doorworks-devicelink-scan-status');
        if (errorLabel) {
            errorLabel.textContent = message;
            errorLabel.hidden = !message;
        }
        if (result) {
            result.hidden = true;
        }
        if (status && message) {
            status.textContent = '';
        }
    },

    async startScan() {
        this._showScanError(null);
        const video = document.getElementById('doorworks-devicelink-scan-video');
        const status = document.getElementById('doorworks-devicelink-scan-status');
        const result = document.getElementById('doorworks-devicelink-scan-result');
        if (result) {
            result.hidden = true;
        }
        if (status) {
            status.textContent = 'Requesting camera access…';
        }

        let deviceLink;
        try {
            deviceLink = await this._module();
        } catch (e) {
            console.error('DoorWorks: failed to load DoorWorksDeviceLink module', e);
            this._showScanError('Could not load the device-link module.');
            return;
        }

        let QrCodeCtor;
        try {
            QrCodeCtor = this._qrDecoderCtor();
            if (!QrCodeCtor) {
                throw new Error('qrcode decoder did not export a constructor');
            }
        } catch (e) {
            console.error('DoorWorks: failed to load QR decoder', e);
            this._showScanError('Could not load the QR code scanner.');
            return;
        }

        // Calling getUserMedia from chrome-privileged script here is
        // UNVERIFIED on a real build - see this panel's XHTML header
        // comment. The only precedent found in-tree
        // (webrtc-preview.mjs) runs inside an active permission-grant
        // flow, not a standalone UI surface like this one, so whether
        // this prompts, silently uses a camera permission already
        // granted to the browser chrome, or fails outright is unknown
        // until tested on a real build.
        try {
            this._scanStream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment' }
            });
        } catch (e) {
            console.error('DoorWorks: getUserMedia failed', e);
            this._showScanError(e.message || 'Could not access a camera.');
            return;
        }

        if (video) {
            video.srcObject = this._scanStream;
            try {
                await video.play();
            } catch (e) {
                console.error('DoorWorks: video.play() failed', e);
            }
        }
        if (status) {
            status.textContent = 'Point the camera at the device\'s QR code…';
        }

        this._scanTimer = setInterval(() => {
            if (!video || video.readyState < video.HAVE_CURRENT_DATA) {
                return;
            }
            let decoded;
            try {
                decoded = new QrCodeCtor(video).decode();
            } catch (e) {
                // Expected on nearly every poll - no QR code in frame yet,
                // or a partial/unreadable one. Not logged; would be noise.
                return;
            }
            if (!decoded) {
                return;
            }

            // parseLinkRequest() doesn't throw on bad input - it's reading
            // untrusted scanned data, so invalid/expired codes are a normal
            // result, not an exceptional one. It returns { ok: false, error }.
            let link;
            try {
                link = deviceLink.parseLinkRequest(decoded);
            } catch (e) {
                console.error('DoorWorks: parseLinkRequest threw unexpectedly', e);
                this._showScanError('That QR code isn\'t a DoorWorks device-link request.');
                return;
            }
            if (!link.ok) {
                // Keep scanning - this frame's code is a QR, but not a
                // valid/current device-link one (could be a stale read of
                // a partially-visible code); don't give up on one bad poll.
                return;
            }

            this.stopScan();
            const nameLabel = document.getElementById('doorworks-devicelink-scan-name');
            const confirmLabel = document.getElementById('doorworks-devicelink-scan-confirm-code');
            if (nameLabel) {
                nameLabel.textContent = link.name;
            }
            if (confirmLabel) {
                confirmLabel.textContent = link.confirmCode;
            }
            if (result) {
                result.hidden = false;
            }
            if (status) {
                status.textContent = 'Request read. Approving it isn\'t built yet (see below).';
            }
        }, 400);
    },

    stopScan() {
        if (this._scanTimer) {
            clearInterval(this._scanTimer);
            this._scanTimer = null;
        }
        if (this._scanStream) {
            for (const track of this._scanStream.getTracks()) {
                track.stop();
            }
            this._scanStream = null;
        }
        const video = document.getElementById('doorworks-devicelink-scan-video');
        if (video) {
            video.srcObject = null;
        }
    }
};

DoorWorksDeviceLinkUI.init();
