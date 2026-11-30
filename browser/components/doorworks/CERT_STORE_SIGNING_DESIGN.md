# DoorWorks cert-store signing: design notes for the missing C++/XPCOM surface

Status: design only, not implemented. Written 2026-11-30 after scoping the
"approve a device-link request" and "sign a door-link/envelope with the
Foundational ID Pair" features, both of which are blocked on this gap.
Intended for whoever (Rohan, Martin, or anyone else comfortable building
and testing a real Firefox/Waterfox checkout) picks up the C++ side -
this document was produced in a sandboxed environment that can read and
grep the mozilla-central source tree but cannot compile or run it, so
nothing below has been build-tested. Treat it as a researched proposal,
not a verified patch.

## The problem

Everything DoorWorks needs to *verify* a signature (door-link, device-link
approval, signed envelopes) is already portable to chrome-privileged JS
via WebCrypto - that work is done (`DoorWorksDoorLink.sys.mjs`,
`DoorWorksDeviceLink.sys.mjs`). But three features need to *produce* a
signature using a certificate's private key that lives in the user's
real certificate store (NSS softoken, or a PKCS#11 hardware token/smart
card), not a WebCrypto `CryptoKey` generated in script:

- Approving a scanned device-link request with the Foundational ID Pair
  (`DoorWorksDeviceLinkUI` scan panel - currently read-only, no Approve
  button, see `browser-doorworks-devicelink.js`).
- Producing a real signed door-link as the *door* side, if DoorWorks ever
  needs Waterfox itself to act as a signer rather than only a verifier.
- Actually signing with a stored cert in KeeWeb's own Digital Signature
  page, if that's ever pointed at a browser-resident key instead of a
  cert KeeWeb manages itself (today KeeWeb uses its own `CertAuthProvider`
  reaching macOS Keychain/Windows CNG/NSS directly, not Gecko's store -
  this document is specifically about Waterfox/Gecko's own store).

Firefox has no such capability exposed to script today. It isn't a
missing convenience method - Gecko *internally* has exactly this
capability (`PK11_SignWithMechanism` against a cert's private key), but
it is wired into the TLS client-certificate-authentication path only,
reachable solely through an internal IPC protocol during a handshake, not
through any XPCOM interface chrome JS can call directly.

## What already works (no new code needed)

Certificate enumeration is solved. `nsIX509CertDB` (service name
`@mozilla.org/security/x509certdb;1`, defined in
`security/manager/ssl/nsIX509CertDB.idl:370`) has `Array<nsIX509Cert>
getCerts()`, returning every cert NSS knows about across all loaded
tokens (softoken plus any PKCS#11 modules). The existing cert manager UI
already does exactly this from chrome JS:

```js
// security/manager/pki/resources/content/certManager.js:318-339
certdb = Cc["@mozilla.org/security/x509certdb;1"].getService(Ci.nsIX509CertDB);
var certcache = certdb.getCerts();
userTreeView.loadCertsFromCache(certcache, Ci.nsIX509Cert.USER_CERT);
```

`nsIX509Cert` (`security/manager/ssl/nsIX509Cert.idl`) exposes enough to
build a picker: `subjectName` (:66), `commonName` (:71), `certType` with
`USER_CERT`/`CA_CERT` constants (:151-161), `tokenName` (:101, which
token/slot holds it), `dbKey` (:140, a stable identifier to pass back
later), `getRawDER()`/`getBase64DERString()` (:170/:179),
`subjectPublicKeyInfo` (:185), `sha256SubjectPublicKeyInfoDigest` (:192).

So a "pick a certificate to approve with" UI is buildable today, in pure
chrome JS, following `certManager.js`'s pattern, filtered to
`Ci.nsIX509Cert.USER_CERT` (certs with an associated private key
reference - see caveat below).

## What's missing: a callable sign()

No attribute or method anywhere on `nsIX509Cert`, `nsIX509CertDB`,
`nsIPKCS11Token`, or `nsIPKCS11Slot` performs a sign operation. The sole
place this happens is C++-internal:
`toolkit/components/resistfingerprinting` is unrelated; the real one is
`security/manager/ssl/ipc/IPCClientCertsParent.cpp`:

- `RecvFindObjects` (:21-72) walks `psm::FindClientCertificatesWithPrivateKeys()`
  and for each result calls `SECKEY_GetPublicKeyType(pubkey.get())`
  (:46), branching on `rsaKey`/`rsaPssKey`/`ecKey` to report key type back
  over IPC - this is the *only* place key-type-of-an-actual-private-key is
  determined; `nsIX509Cert` doesn't expose it, only the public key's own
  encoded info (which can't by itself confirm a private key exists).
- `RecvSign` (:78-133) does `PK11_FindKeyByAnyCert(cert, ctx)` (:91) to
  get the `SECKEYPrivateKey`, selects a PKCS#11 mechanism
  (`CKM_ECDSA`/`CKM_RSA_PKCS`/`CKM_RSA_PKCS_PSS`/`CKM_RSA_X_509`,
  :101-119) based on key type and requested params, then calls
  `PK11_SignWithMechanism(key, mechanism, params, &sig, &hash)` (:127).

This whole path is reached only through the internal `PClientCerts` IPC
protocol (socket process to parent process), triggered exclusively
during a TLS handshake needing client-cert auth. It is not a
general-purpose "sign this buffer with this cert" primitive: no
caller-supplied arbitrary digest, no cert picker, no JS entry point -
just "sign this handshake transcript with whatever cert the user already
picked for TLS."

Confirmed not available anywhere else: `osclientcerts/src/backend_windows.rs`
implements the equivalent signing as a PKCS#11 module NSS itself loads
(the Windows-CNG-backed virtual token), so it's reached the same way -
only through NSS's internal TLS-auth machinery, never through a
standalone JS call. `nsIContentSignatureVerifier.idl` (:17) and
`nsIX509CertDB.asyncVerifyPKCS7Object`/`asPKCS7Blob` (:378, :428) are
verify/encode-only, no corresponding sign.

## Proposed new surface

Add a new method, either on `nsIX509Cert` directly or on a small new
interface (cleaner, since it's a capability not every consumer of
`nsIX509Cert` needs):

```idl
// new: nsIX509CertSigner.idl (or similar name)
interface nsIX509CertSigner : nsISupports {
  // mechanism: a string naming one of a small supported set -
  // "ECDSA", "RSA-PKCS1", "RSA-PSS" - mirroring the branch in
  // IPCClientCertsParent.cpp:101-119, not a raw PKCS#11 CKM_* constant,
  // to keep the script-facing API from leaking NSS internals.
  // digestAlgorithm: "SHA-256" | "SHA-384" | "SHA-512", matching what
  // DoorWorksDoorLink.sys.mjs's Algorithms table already uses, so the
  // two sides of signing/verifying agree on naming.
  [implicit_jscontext]
  Promise<ArrayBuffer> signWithCertificate(in nsIX509Cert cert,
                                            in ACString mechanism,
                                            in ACString digestAlgorithm,
                                            in Array<octet> data);
};
```

Implementation sketch, following `IPCClientCertsParent::RecvSign`
almost line for line, but invokable directly rather than only over the
`PClientCerts` IPC protocol:

1. `PK11_FindKeyByAnyCert(cert->GetCert(), /* wincx */ nullptr)` to get
   the `SECKEYPrivateKey*`. If null, reject - no usable private key
   (this is also the only reliable way to answer "does this cert have a
   signable private key", since there's no cheaper existence check;
   expect this call to legitimately prompt for a PKCS#11 token
   login/PIN if the token isn't already authenticated, same as TLS
   client-auth does).
2. Map the requested `mechanism`/`digestAlgorithm` pair to a
   `CK_MECHANISM_TYPE` + params the same way
   `IPCClientCertsParent.cpp:101-119` does, but hash the caller's `data`
   with the requested digest first (TLS's `RecvSign` signs a
   pre-built, already-hashed-appropriately transcript; DoorWorks needs
   to sign arbitrary application data, so the digest step needs to be
   explicit and caller-controlled here rather than implicit).
3. `PK11_SignWithMechanism(key, mechanism, &params, &sigItem, &hashItem)`
   (mirrors :127), return the raw signature bytes. For ECDSA this
   returns NSS's native raw `r||s` - convenient, since that's exactly
   the form `DoorWorksDoorLink.sys.mjs`/`DoorWorksDeviceLink.sys.mjs`
   already use for WebCrypto-verified signatures, no DER conversion
   needed on this side (unlike the CSR self-signature case, which is
   DER and already has `derEcdsaSigToRaw()` to handle it).
4. Never copy the private key material out of NSS; the key handle stays
   inside `PK11_SignWithMechanism`'s call, consistent with how TLS
   client-auth already treats it.

## Consent / UX gating

This is the part that most needs a second opinion before building,
because it's a policy decision, not just an engineering one: letting a
browser-chrome feature (DoorWorks) use the *same* private key that TLS
client-certificate authentication uses is a meaningfully bigger exposure
than TLS auth itself, which only ever signs an ephemeral handshake
transcript tied to one specific connection. A general `signWithCertificate()`
callable from chrome JS needs its own explicit per-use consent, not
reuse of any existing TLS cert-selection consent.

Precedent to follow: `clientauthask.js`
(`security/manager/pki/resources/content/clientauthask.js`) is the
existing prompt shown when a site requests a client certificate - it
already does "ask the person to pick/approve use of a specific stored
cert" and would be the right model for a DoorWorks-specific prompt
("DoorWorks wants to sign [this door-link / this device approval] using
your certificate '[CN]'. Approve?") shown once per sign call, not cached
silently, given each use is a real act of approving a lobby/device/
document rather than a passive protocol handshake.

## Open questions for whoever implements this

- Should this live behind a pref (e.g.
  `security.doorworks.allow_cert_signing`) default-off, given it's new
  attack surface on the private key store? TLS client-auth already has
  an analogous gate in some configurations; worth checking current
  convention before adding a new one.
- Does the PKCS#11 token login prompt (if the token needs a PIN) compose
  cleanly with a DoorWorks-specific consent prompt layered on top, or do
  they collide/double-prompt? Needs testing on a real build with an
  actual PIN-protected token (a software softoken cert alone won't
  exercise this path).
- Smart-card/hardware-token latency and failure modes (card removed
  mid-sign, wrong PIN, token locked) aren't modeled here at all - the
  TLS path handles these as connection failures; DoorWorks needs its own
  user-facing error messages for each.
- Should `mechanism` be inferred from the cert's own key type instead of
  caller-supplied, removing a class of "caller asked for RSA-PSS against
  an EC key" mismatch entirely? Leaning yes - the caller already knows
  which digest algorithm DoorWorks policy requires, but there's no good
  reason to make it specify the key-type-dependent mechanism string too,
  when it's already paying to call `PK11_FindKeyByAnyCert` and go on to
  look at the returned key's type.

## What ships without this

Everything that only *verifies* signatures - door-link checking, device-
link approval verification, device-link request parsing/display, KeeWeb's
own envelope signing using KeeWeb's own `CertAuthProvider` - is unaffected
and already real. This gap only blocks Waterfox itself from being a
*signer* using certs from its own Gecko-managed store.
