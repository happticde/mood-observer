# Protection boundary review

**B1 · F-017.** Keep the [profile](security-protocol.md#encoding-and-key-roles)
experimental. Use the boundaries below when testing first enrollment.
Choosing a production library or trusting a deployment needs separate
evidence. The [accepted decisions](overview.md#client-strategy) still govern.

## Who can read what?

| Reader | What they can learn | Limit to enforce |
| --- | --- | --- |
| Static client publisher | Fetch times, network address, browser and shell version. Anyone who can replace a build, script or service worker can capture the next password, local unlock, recovery document or unlocked history. | Give the service operator no path to publish client code. Installing a web app still trusts its updates. |
| Service, relay and transport terminator | Credentials during sign-in, session handles, instance, account and public device identities, roles, status and recipient relationships. The relay can correlate encrypted objects and infer activity. | Authenticate the selected service. Treat responses as data. A session, reset or changed server row cannot authorize a content key. |
| [Console administrator](decisions/005-instance-registration.md#registration-console) | Registration policy and invitation lifecycle, including the code at issuance. | No session or content authority. A host or database owner can also inspect verifiers and stored metadata, change rows, bypass row policies, withhold changes or fork views. Treat that owner as a hostile relay. |
| [Limited enrollment](decisions/008-device-identity-and-recovery.md#history-access) | Full current settings, including labels and rules, plus observations and historical settings from the start of its authorization day in the account calendar. With every ciphertext it can also see public routing data. | Check dates locally before releasing keys, including both sides of corrections. Preserve the meaning of in-scope entries. Exclude pre-grant versions and the content recovery secret. Previously disclosed copies can survive revocation. |
| Reader of a stolen backup | A server dump can include names and credential verifiers. A user archive exposes its size and any clear headers. Inventory and recipient links depend on the final layout. The matching content secret and package let the reader open the archive offline. A copied local vault permits offline guessing. | Omit live sessions and device private keys from exports. Never put the recovery document in the archive. A limited export contains only its allowed view and no full recovery package. Inspect the inventory and headers on isolated restore and recheck revocations before resuming. |

Review the publisher's source, build credentials, deployment permissions,
domain control, transport termination and worker update path together.
A shared administrator across two origins defeats the separation. Serve
reviewed, versioned local assets under a restrictive script policy. Reject
framing, remote code, redirects and mixed shell versions. Pause unlock and
dispatch on an incompatible update. Verify offline restart with the last
compatible shell. The loopback fixtures share a machine and operator.
They establish no independent publishing chain. See the
[Web Crypto security considerations](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#security-considerations).

## Two accounts across the session boundary

The [browser probe](../../tests/postgres/sessions/browser.mjs) inspected
requests and responses in memory at the local HTTPS proxy.
It compared fields against two synthetic accounts without saving traffic.
Chrome passed on PostgreSQL 17 and 18. Brave passed on 18.

| Observed exchange | Consequence |
| --- | --- |
| Login sent only username and password in the body. Success returned only a handle. A failed switch to B and its successful retry also presented A's bearer handle for rotation. | The service can link both accounts even on failure. The [client](../../client/session.ts) locked A immediately. Successful rotation invalidated A's handle. Avoid recording the association in diagnostics. |
| Session lookup returned only the active internal account identifier. Expiry returned an empty rejection. Offline logout needed an online retry before the service rejected replay. | The service sees the handle and account. A local lock alone cannot revoke a copied handle. An online logout returned no body. |
| The browser sent neither cookies nor referrers. Redirects and another publisher failed. Cookies, web storage, IndexedDB and Cache Storage stayed empty. | This applies to the sign-in page. The separate [offline fixture](security-experiment.md#offline-restart-sequence) retains wrapped keys, salt, nonces, ciphertext and the cached shell. |

The [inspector](../../tests/postgres/sessions/check.mjs) found no plaintext
test passwords, invitation codes or issued handles in the scanned account
and session rows or service and database logs. The browser check scanned
diagnostics and response headers plus request headers outside Authorization
for passwords and handles. The service stores password hashes and session
verifiers. Unfiltered reads, foreign writes and worker retries stayed scoped
on one pooled connection after rejection, logout, expiry and restart.
These checks cover two authenticated accounts. The encrypted relay and
device experiments each exercise a single synthetic account.

## What the relay needs

Allow only routing and authorization metadata for encrypted sync. Bind
the instance, account, history, generation, public signer and key role,
membership tips, opaque operation, attempt, parent, recipient and grant
references and ciphertext digest. The [wire experiment](security-experiment.md#what-crossed-the-boundary)
sent a signed record and recipient copy. It exposed lengths, nonces,
public encapsulations and retry linkage. Timing, address, sizes, fan-out
and repeated identifiers can reveal routines even without plaintext.
The test uses fixed recipient and grant labels. Verify the actual key
and grant before distribution. Never infer eligibility from a route.

Encrypt effective dates, grant cutoffs, zones, capture times, observation
types, settings, labels, signals, self-checks, summaries and edit details.
Keep local passphrases, usable decryption and signing keys, the content
recovery secret and document answers off the wire. The independent
account code goes only to its reset endpoint on redemption.
Suppress bodies, authorization, query secrets, persistent
identifiers, crash payloads and private fields in browser, proxy, service
and database diagnostics. Allow coarse outcomes and short-lived request
references. Recheck deployed logs, crash reports and restored backups.

## Key boundaries for enrollment

- Keep the [account password and reset code](decisions/006-local-account-recovery.md)
  separate from content and device keys. Bind registration once to the
  initial scope, generation, public keys, signed root and encrypted package.
  Verify both document answers locally before any save, including offline.
  The [trust fixture](../../tests/trust/web/history.mjs) puts the account
  code verifier in the public root, available with the package on sign-in.
  Keep that verifier exclusively in the account service for B2. Restrict
  package reads to the [recovery path](security-protocol.md#recovery-without-an-enrolled-client).
- Separate enrollment keys for service challenges, record signatures,
  sensitive approvals and receiving revision keys. Check purpose, actor,
  scope, parent state and grant independently of a key identifier.
  Consume a service challenge once. A diagnostic receipt proves no grant.
  Generate a new content key and nonce per encryption attempt. Preserve
  the operation on retry and recheck eligibility before sending.
- Use a separate local passphrase to protect a random vault key. Bind
  storage to scope, generation, enrollment, format and purpose. Validate
  version and resource bounds before derivation. Require fresh local
  authentication to open the approval key for one action. The
  [trust vault](../../tests/trust/web/storage.mjs) reopens one key store
  for all roles. It cannot demonstrate independent approval protection.
  Lock all tabs on account switch and stop workers without losing the queue.
- Keep recovery signing and recipient private keys in the protected
  package. A matching document authenticates the root and can recover
  available history. It cannot prove freshness. The
  [limited device](device-trust-experiment.md#what-was-verified) failed to
  open both excluded copies. A relay can still
  [withhold revocation](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation)
  from an offline writer. Preserve known restrictions across retries.

## What the implementations verified

| Mechanism | Reproduced evidence | Remaining limit |
| --- | --- | --- |
| Payload encryption | [Node.js Web Crypto](../../tests/devices/check_webcrypto.mjs) matched ciphertext and tag in [NIST AES-256-GCM example 5](https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/AES_GCM.pdf#page=27). Truncation, a different key and changes to each authenticated header field failed. | Keep calendar and purpose checks in the client. A valid tag cannot establish a history grant. |
| Signatures and encoding | The same test verified the published P-256 signature over the SHA-256 example in [RFC 6979 A.2.5](https://www.rfc-editor.org/rfc/rfc6979.html#appendix-A.2.5) and rejected truncation. Browser and .NET verified each other's fixed-width signatures with protected [ESP256](https://www.rfc-editor.org/rfc/rfc9864.html#section-2.1) and key identifier. | The vector covers verification only. The fixed [COSE single signature](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.2) envelopes exercise one map. The .NET reader uses [length-first ordering](https://www.rfc-editor.org/rfc/rfc8949.html#section-4.2.3). Require core deterministic ordering and duplicate, size and role checks in a maintained codec. |
| Recipient copies | The [OpenSSL peer](../../tests/interop/peer.c) derived the published receiver from its test seed, rejected changed associated data and opened sequence zero of [RFC 9180 A.3.1](https://www.rfc-editor.org/rfc/rfc9180.html#appendix-A.3.1). The browser matched the ciphertext starting from the shared secret. Both directions also worked with fresh keys. | [OpenSSL](https://docs.openssl.org/4.0/man3/OSSL_HPKE_CTX_new/) supplies a complete Hybrid Public Key Encryption implementation. Browser Web Crypto supplies primitives to a handwritten test adapter. Require a maintained browser implementation before adoption. Base mode needs the distributor's outer signature and separate replay checks. |

Chrome and Brave each completed the [four offline restarts](security-experiment.md#offline-restart-sequence)
and [device trust checks](device-trust-experiment.md#what-was-verified).
The relay rejected eight uploads before commit, covering both signatures,
an untrusted writer, another account, a mismatched copy, another algorithm,
a non-minimal length and trailing bytes. Three re-encrypted retries returned
the original envelopes. Both browsers declined persistence. Both use Chromium.
Keep fixture encoders, literal identifiers, test keys, synthetic secrets and
diagnostic receipts out of the product. In particular, the trust fixture
hashes a JSON record including its signature. Use the verified deterministic
body for stable references across signatures in the proposed profile.

## Local unlock

The [synthetic probe](../agents/dev-env.md#local-unlock) checks the
[RFC 9106 section 5.3 vector](https://www.rfc-editor.org/rfc/rfc9106.html#section-5.3)
in Node.js. The timing uses the [64 MiB option](https://www.rfc-editor.org/rfc/rfc9106.html#section-4)
with three passes, four lanes, a random 16-byte salt and a 32-byte result.
Both desktop browsers returned `NotSupportedError` on importing an
Argon2id key with the [Node.js Web Crypto interface](https://nodejs.org/docs/latest-v24.x/api/webcrypto.html).
The browser comparison used a temporary [hash-wasm 4.13.0](https://www.npmjs.com/package/hash-wasm/v/4.13.0)
WebAssembly build. Its interface omits associated data, so it cannot run
the full published vector. Instead, before timing, the browser matched
Node's 32-byte result for a common fixed input at the measured cost.

The browser baseline reproduces the offline fixture's password-based
key derivation function (PBKDF2) with SHA-256 and 600,000 iterations.
Each run times derivation, unwrapping a random vault key and authenticating
a 1 KiB encrypted snapshot in memory. A different passphrase, another
account binding and a substituted snapshot each failed before timing.

| Platform and runtime, five warm unlocks | Derivation | Median | Range |
| --- | --- | --- | --- |
| macOS, Node.js 24.24.0 | Native Argon2id | 25 ms | 24–25 ms |
| macOS, Chrome 159.0.8154.113 | WebAssembly Argon2id | 102 ms | 100–111 ms |
| macOS, Brave 159.1.101.67 | WebAssembly Argon2id | 104 ms | 101–116 ms |
| Android 13, Chrome 154.0.8037.92 | WebAssembly Argon2id | 477 ms | 472–511 ms |
| macOS, Chrome 159.0.8154.113 | PBKDF2 | 40 ms | 40–40 ms |
| macOS, Brave 159.1.101.67 | PBKDF2 | 40 ms | 40–40 ms |
| Android 13, Chrome 154.0.8037.92 | PBKDF2 | 153 ms | 153–153 ms |

Desktop browsers ran headless on an Apple M4. The Android run used a
physical device and Chrome in the foreground. The first USB connection
timed out before loading the page. A new loopback connection ran the
same probe with a local wrapper to return only the result line over USB.
Each sample is rounded to a millisecond. Timings exclude startup, storage,
user input and loading a real history.

Keep Argon2id at this cost as a candidate for enrollment tests. Budget for
roughly half a second on the tested phone. Keep user-initiated derivation
off the main thread and separate from background sync. Measure responsiveness,
memory pressure and interruption in the client before choosing production
parameters. A faster
PBKDF2 measurement alone does not justify a fallback. Neither the test
bundle nor its script policy belongs in the application.
