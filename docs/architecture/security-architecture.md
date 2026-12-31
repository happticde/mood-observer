# Security architecture for asynchronous devices

**Engineering proposal.** The [accepted architecture decisions](overview.md#client-strategy)
and [product decisions](../product/product-decisions.md) govern. This
proposal covers F-016 through F-018 for v0.1.0 and the browser workflows
for v0.2.0. External sign-in (F-022) and the personal security log (F-023)
remain unscheduled. No protocol, library or release has been approved here.

Use end-to-end encryption for personal content, including self-checks,
actions and any saved results. Encrypt each revision on the writing device.
Give each eligible enrollment a protected copy of that revision's key.
Any authorized peer that can read the revision can supply a missing copy
later. Keep a separate copy for user-controlled recovery. The server can
relay these copies while the writer is offline. It cannot add a reader.

## Planning boundary

Start [v0.1.0 planning](implementation-plan.md) with the accepted client,
service, account and device rules. The first implementation can test an
authenticated account boundary without storing personal content. Keep
registration closed to real users during these checks. Review the
publisher boundary, session design, local unlock and protocol profile
before relying on them for encrypted sync. The experiments use disposable
implementations and synthetic data.

[D-039 through D-041](../product/product-decisions.md#clarification-after-product-validation)
fix the outcomes for [offline date assignment](#calendar-and-write-authority),
[incomplete delivery](#a-new-phone-at-noon) and [loss of trusted state](#recovery-and-continuity).
The [prototype protocol](security-protocol.md) specifies how to test the
proposed mechanisms separately from those decisions.

## Trust and deployment

The [static SvelteKit client](decisions/001-clients.md) runs in an ordinary
desktop tab or on Android. Use an independently controlled client origin,
including its build, hosting, updates and service worker. Let the user
choose and verify the encrypted connection to their instance. Treat all
responses as data. Bundle scripts locally, restrict executable sources with
a Content Security Policy, reject embedded pages and keep third-party
scripts, analytics and remote templates out of the unlocked client.

An operator able to replace that code can read unlocked data. A second
hostname under the same administrator offers no protection against this
[browser threat](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#security-considerations).
Self-host the service independently of the trusted client publisher. A
user serving their own client must also trust that deployment. Do not
offer a combined deployment as protection from its publisher.

| Boundary | Responsibility and limit |
| --- | --- |
| Trusted unlocked client | Authenticate device changes, enforce history grants, encrypt and calculate locally. A compromised client can disclose what it can open. It cannot recall copies already disclosed. |
| [ASP.NET Core service](decisions/003-backend-framework.md) | Handle accounts, registration, sessions, device access checks and encrypted relay. A hostile operator can bypass service policy, inspect metadata, fork views, suppress deliveries or deny access. |
| [PostgreSQL](decisions/002-server-database.md) | Enforce row-level security against application mistakes. Derive account context from authentication in every transaction. Recheck resource, session and device permissions on every retry and worker operation. A privileged operator can bypass database controls. |

Use the instance, immutable internal account and a random identifier for
this encrypted history together as the scope. A fresh start gets a new
history identifier. Include the scope in signed operations, local storage
partitions, grants, recipient copies, backups and deduplication. Never use
a username, address or an identifier supplied in a request as authority.

## Account and local unlock

Keep the [invitation transaction and console roles](decisions/005-instance-registration.md)
on every registration route. Use local ASP.NET Core Identity without email.
For single-factor passwords propose a 15-character minimum, support at
least 64 characters and password managers, reject common or compromised
choices locally at the service and throttle attempts. Use a maintained
salted password hasher. Follow [NIST password guidance](https://pages.nist.gov/800-63-4/sp800-63b.html#passwordver).
Keep server data protection keys persistent and separate from content.

| State | What it permits | What survives a restart |
| --- | --- | --- |
| Online sign-in | Account operations within the session's permissions. Require the additional proofs in [ADR-007](decisions/007-device-revocation.md#who-can-change-device-access) for device changes. | A short-lived, revocable opaque session handle lives only in page memory. Sign in again to sync after closing the page. |
| Local unlock | Use this enrollment's protected local data indefinitely offline. | An encrypted vault and cached application shell. Enter a separate local password after restart. |
| Fresh local authentication | Confirm one sensitive action, including a device-based password reset. | No reusable authorization. Unlock a separately protected signing key for this action and discard the unlocked key afterwards. |

For [sync sign-in after local unlock](../product/product-decisions.md#signing-in-after-local-unlock),
retain the current unlock only for the paired account on this instance.
Hide the history during sign-in. Enable sync only after the server account
and history fingerprint match the unlocked enrollment. Allow a retry
without retaining either password. A lock during sign-in invalidates the
attempt, even if a successful response arrives later.

Send the session handle only in the authorization header to the selected
secure origin. Reject redirects. Allow explicit trusted client origins
through [cross-origin resource sharing](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#third-party_cookies).
Avoid ambient cookies, third-party cookie dependencies and persistent
[session tokens](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
Store a verifier, expiry and account session generation at the service.
Check them on every operation. Rotate on reauthentication. Invalidate on
logout and invalidate all sessions and sign-in tokens on either reset path.
Require a new sign-in and device check before resuming uploads.

Protect a random local vault key with the **Local password** chosen in this
browser. Keep it independent of the **Account password** used to sign in.
Benchmark [Argon2id](https://www.rfc-editor.org/rfc/rfc9106.html#section-4)
with a random salt and versioned, bounded parameters on both targets.
Use separate protection for the fresh proof key. A copied vault permits
offline guessing, so a short code alone is inadequate. A device signature
proves key possession. The trusted client enforces the fresh prompt.
A compromised client could bypass that prompt.

Commit encrypted records and queue entries atomically in IndexedDB before
confirming a tap. Cache only the versioned static shell. Keep plaintext,
local passwords, usable keys and recovery secrets out of persistent browser
storage. Lock on explicit request, inactivity or account switch, clear
in-memory access across tabs and stop sends without losing queued edits.
Serialize writes and security transitions per scope across tabs. Workers
may schedule retries but cannot unlock a vault. Resume while unlocked on
the next launch. Explain [storage loss](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
and failed saves. Losing the local password can lose unsynced work. Re-enroll
to recover synchronized data.

For [optional OpenID Connect](decisions/004-account-sign-in.md), the service
validates issuer, audience, signature, nonce and request state in an
[authorization code flow with proof of possession of the code verifier](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1).
Bind a single-use handoff to the initiating browser and exact return origin.
Keep provider tokens at the service. Require fresh account authentication
and proof of the external identity to link a unique issuer and subject.
A first unlinked sign-in must satisfy registration policy to create an
account. Never match by email. Before unlinking, verify a remaining
sign-in method. Invalidate affected sessions and log the change.

### Browser session review

[A3](implementation-plan.md#a3) tests local sign-in while registration is
closed. The [static client](../../client/session.ts) accepts one exact HTTPS
service origin. It omits cookies, [refuses redirects before following them](https://developer.mozilla.org/en-US/docs/Web/API/Response/redirected)
and keeps its bearer handle in page memory. The [service](../../server/sessions/BrowserSessions.cs)
rejects missing and untrusted origins before dispatch. It also limits
[cross-origin responses](https://learn.microsoft.com/en-us/aspnet/core/security/cors?view=aspnetcore-10.0)
to the configured client. A direct caller can claim that origin. Each
protected operation still requires the handle.

| Request | Authority and lifetime |
| --- | --- |
| `POST /login` | Verify a username and password with Identity. Return a fresh random 32-byte handle and retire any presented handle atomically. No device grant, content key or administrator access follows. |
| `GET /session` | Return only the internal account ID. The [session verifier](../../server/sessions/Session.cs) hashes the bearer handle and resolves the account inside the same transaction that scopes database access. |
| `POST /logout` | Delete the presented session. A failed switch or interrupted logout locks the previous session locally. Retry online to rotate or revoke it. Closing the page loses the handle without revoking a copy held elsewhere. |

The [migration](../../server/migrations/003_sessions.sql) stores the digest,
account, generation and absolute expiry. A service restart preserves valid
sessions. Each attempt [locks](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS)
the session and account through the operation and checks expiry after
the lock wait. A generation change invalidates earlier sessions and
prevents issuance from an earlier credential check. Both [password resets](#password-reset)
advance the generation in the reset transaction.
Keep live sessions out of backup restoration.

The runtime has no direct table grants on accounts or sessions. Its
functions can retrieve a password hash by normalized name and issue
sessions. This trusts the service with account authentication. A stolen
handle can be replayed until revocation or expiry. The 15-minute lifetime
and [limit](https://learn.microsoft.com/en-us/aspnet/core/performance/rate-limit?view=aspnetcore-10.0)
of 30 attempts per minute per peer address and service process are
provisional. Review proxy addressing, publisher control, logging and
password policy before deployment. The [local checks](../agents/dev-env.md#browser-sessions)
do not establish those deployment guarantees.

## Establishing device trust

1. **Create once.** Bind initial setup to the successful registration
   transaction. Generate independent device signing and recipient keys
   locally, including separate keys for service challenges and sensitive
   approvals. Create a random content recovery secret. Use it to protect
   a recovery package containing independent decryption and authorization
   private keys. Pin the fingerprint of the initial signed device list,
   scope and recovery public keys in the saved document. Store the encrypted
   package with the service and include it in full encrypted backups.
2. **Verify the document.** Follow [ADR-006](decisions/006-local-account-recovery.md#one-recovery-document).
   Generate the account code independently and register only its verifier.
   Only the account code is redeemable at the service. Keep the content
   secret and both check answers local. Before enabling any personal save,
   verify selected parts of both secrets locally and commit the first
   full grant. Make interrupted setup resumable for the same setup proof.
   An empty device list never restarts setup.
3. **Pair.** Sign in on the applicant or authorize a
   [QR request on the desktop](#qr-pairing-in-the-home-test-instance).
   The applicant generates fresh keys and a single-use
   request proving possession. Bind scope, purpose, public keys, random
   challenge and expiry. Compare both ends of the exchange outside the
   relay using a scanned code or an accessible manual fingerprint check.
   Authenticate the applicant's keys to the approver and the approving
   device, history fingerprint and verified state to the applicant.
   Reject substitutions, wrong instances, expired requests and replays.
4. **Grant.** Bind the verified current configuration reference to the
   grant. Show the current configuration exposure, first accessible
   day and target before signing. An authorized peer may approve ordinary
   access. Pin the verified chain on the new device before using keys.
   Only a full-history peer or reauthentication plus local content recovery
   can sign a separate upgrade for that enrollment. A request grants nothing.
   Recovery can also authorize enrollment without a peer.

Persist [pending setup and approval](security-protocol.md#interrupted-enrollment)
before sending the signed change. Keep delivery retryable after approval.
Recheck current authority before every release. If classification fails,
withhold the key and show a gap. Only the exact verified configuration
reference qualifies for the current configuration exception.

Use distinct signed messages for each purpose. For service proofs, sign a
fresh server challenge bound to the exact action, scope, target, request
and expiry. Verify current authority and consume it once in the transaction.
For a forgotten password, allow a reset-specific challenge without a live
session. Require the authorized, unblocked device and fresh local proof or
the separate single-use account code. Never allow a service challenge to
double as a history grant.

### First enrollment

[B2](implementation-plan.md#b2) implements the first grant for synthetic
accounts. It follows the [key boundaries](protection-review.md#key-boundaries-for-enrollment).
The [wire format](security-protocol.md#encoding-and-key-roles) remains a
proposal. This implementation signs one fixed array of validated ASCII
strings using compact JSON in UTF-8.

1. The [client](../../client/enrollment.ts) obtains the instance and reserved
   account from the [invitation](decisions/005-instance-registration.md#registration-console).
   It creates a new history, generation and enrollment. The [identity](../../client/identity.ts)
   has four distinct device keys for service proofs, record signatures,
   sensitive approvals and receiving content. Two more key pairs belong
   to recovery. The random content secret encrypts the recovery signing
   and receiving keys together with AES-256-GCM. The scope, enrollment
   and all six public keys are authenticated.
2. Save one document with the independent account code and content key,
   the public root and its SHA-256 fingerprint. The root includes the
   profile, purpose, scope, generation, enrollment, six public keys and
   encrypted package digest. The recovery authority signs the root.
   The client checks one randomly selected eight-digit hexadecimal group
   from each secret locally. Until both match, the draft exists only in
   memory. An interruption here requires a new document.
3. Before sending registration, persist the verified pending setup in the
   [vault](../../client/vault.ts). A separate local password protects a
   random vault key. The test profile uses [Argon2id](protection-review.md#local-unlock)
   with 64 MiB, three passes and four lanes. The approval key uses a second
   random salt and separate encryption. Routine unlock leaves it sealed.
   Bind each encryption to the format, purpose, service origin, instance,
   account, history, generation and enrollment.
4. Register the account code verifier (SHA-256 of the random code bytes)
   and a commitment (SHA-256 of the root bytes followed by its 64-byte
   signature and the 32-byte verifier). The [migration](../../server/migrations/004_first_enrollment.sql)
   keeps these on the account. The verifier stays outside the public root
   and recovery package. Existing accounts without a commitment can sign
   in but cannot obtain an initial grant.
5. After sign-in, unlock the same pending vault. Send the root, signature,
   encrypted package and a service-key signature over the activation
   purpose and commitment to [POST /enrollment](../../server/sessions/FirstEnrollment.cs).
   Verify the session, scope, exact commitment, public keys and signatures.
   Record the initial grant once. An identical retry returns the same
   commitment. This proof authorizes only this initial operation. The
   endpoint never returns the package or verifier.

Before registration commits, retry with the same invitation and protected
setup. If the reply is lost, try signing in first. After registration,
retry activation from that account without reusing the invitation. Only a
matching response and a successful local transaction enable the full-history
save callback and remove the pending verifier. A browser restart requires
local unlock. Clearing site data after registration requires a separate
recovery path. An empty device list confers no authority.

The trusted client enforces document verification. The service cannot
prove that a person saved the document. An acknowledgment cannot prove
future availability. The [checks](../agents/dev-env.md#first-enrollment)
exercise the save boundary with a synthetic callback and the
[first encrypted revision](#one-writer-and-a-lost-reply).

## Revision keys and delivery

Start with [direct distribution](content-key-options.md). One shared history
key breaks the date boundary. Day groups still need a split on revocation
and reconciliation between offline writers. For 20 revisions and three
readers, direct delivery costs 60 device copies plus 20 recovery copies.
Measure long histories before optimizing.

| Protected object | Creation and use |
| --- | --- |
| Revision | Generate a fresh random content key for each immutable version. Encrypt and authenticate the payload, including effective day, calendar version, original meaning and links to previous versions. Keep one stable operation identifier through retries. |
| Signed record | Bind format, scope, writer, operation, unique encryption attempt, parent references, verified membership state and ciphertext digest. Authenticate routing fields as associated data. A new encryption attempt gets a new key and nonce. |
| Recipient copy | Encrypt the content key separately to each verified eligible device public key and the pinned recovery public key. Sign the binding to the exact record digest, recipient key, grant and distributing device. Allow adding a copy without changing the author's signature. |
| Configuration | Produce a separate encrypted snapshot of current settings with its own key. Include no prior versions, observations or aggregate history. Preserve the indicator meaning inside each observation. Apply the day boundary to historical configuration versions. |

Evaluate maintained implementations against the [prototype profile](security-protocol.md#encoding-and-key-roles).
Compromise of a long-lived recipient key can expose earlier copies
encrypted to it. Do not retain recovery private keys on enrolled devices.

### One writer and a lost reply

[B3](implementation-plan.md#b3) implements a single creation with no parent.
The [first enrollment](#first-enrollment) is the only writer and the only
full grant. Its signed root pins both recipients. The digest of the root
body identifies this membership state. As in enrollment, the signed
objects use compact UTF-8 JSON arrays of validated ASCII strings.
All signatures cover the array before appending the signature.

1. The unlocked [writer](../../client/writer.ts) stages a serialized edit.
   The [client](../../client/revision.ts) encrypts up to 64 KiB with a
   fresh AES-256-GCM key and 12-byte nonce. The authenticated header binds
   format, purpose, instance, account, history, generation, enrollment,
   membership, random operation and attempt identifiers and empty parent.
   The record key signs the header, nonce and ciphertext including the tag.
   The receipt is the SHA-256 digest of that body, independent of the signature.
2. Encrypt the content key separately to the device and recovery keys using
   [Hybrid Public Key Encryption (HPKE)](https://www.rfc-editor.org/rfc/rfc9180.html#appendix-A.3).
   Each copy authenticates its own purpose, scope, distributor, membership,
   receipt and recipient point. The writer also signs the encapsulated key
   and encrypted copy. The [vault](../../client/vault.ts) protects the
   attempt and digest together before transmission. An unlock can find
   pending operation IDs within that scope after a restart.
3. For each upload or retry, obtain a one-minute challenge from
   `POST /revision-challenge`. Only the latest challenge for that session
   is valid. The service key signs the commit purpose, scope, membership,
   challenge and digest of all three signed arrays in order. The
   [service](../../server/sessions/Revisions.cs) checks the authenticated
   session, consumes the challenge and verifies the grant, both recipients
   and all signatures before looking up a receipt.
4. `POST /revisions` commits one [account-owned row](../../server/migrations/005_revisions.sql)
   containing the record, both copies and receipt. Uniqueness covers
   account, history and operation across attempts and generations.
   A retry returns the original receipt, record and device copy. The client
   verifies and decrypts both attempts. Equal UTF-8 content confirms the
   operation even after re-encryption. A different edit raises a conflict.
   Keep the pending attempt on conflict, interrupted confirmation or
   invalid evidence. Never delete a replacement on a delayed reply.

The [restore check](../agents/dev-env.md#encrypted-revisions) opens the
recovery copy locally with the matching document and encrypted package.
The writer endpoint returns neither. This checks access to available bytes.
It cannot establish that the service kept every revision. The test publisher
supplies the experimental HPKE adapter. A [maintained browser provider](protection-review.md#what-the-implementations-verified)
and wire format review remain open. [Revocation](#permanent-device-removal)
advances the signed state for this writer. See [recovery after loss](#content-recovery-and-fresh-start)
and [alternating writers](#alternating-writers-and-confirmed-import) for later changes.

### QR pairing in the home test instance

For [D-052](../product/product-decisions.md#pairing-a-phone-at-home), the
account sign-in and device approval both happen on the authorized desktop.
The [home service](../../tests/home/service/QrPairing.cs) exposes one
short-lived exchange through `POST /qr`. The [client](../../client/home/qr.ts)
uses the same signed grants as [manual pairing](#limited-pairing-and-a-separate-upgrade).

- The writer signs a random invitation and its root digest. The QR carries
  the publisher address and these two values in a fragment. The client
  clears the fragment and checks the signed enrollment, instance and digest.
  Keep the code private. It can start one request, never sign in or sync.
- The service binds the invitation to the live desktop session verifier,
  account and enrollment. It checks them on every operation. The first
  matching scan binds an in-memory phone nonce. No login handle, vault key
  or local password passes between devices. The service keeps one current slot
  per account and at most 1,024 issued code digests per test process.
- The phone protects fresh keys in the vault and signs its own request.
  The desktop checks that exact request. The phone verifies the offer
  under the scanned root and answers the encrypted challenge. Both screens
  derive the same label from the full comparison. The desktop requires
  explicit comparison and fresh local authentication with the local
  password for Mood Observer on the desktop before limited approval.
- Before approval the phone can access only its exchange. After approval a
  new signed read returns the exact grant, sealed configuration and signed
  membership evidence. The phone verifies these before enabling local saves.
  Device confirmations, sync and history delivery require normal sign-in.
- Invitations expire in ten minutes or at the earlier request deadline.
  A two-minute delivery window only serves previously committed approvals.
  A confirmed cancellation retires the unapproved request. A fresh scan
  can replace a pending applicant after proof of the old keys and a check
  for an absent or expired, unapproved request. Keep approved vaults intact.
  A service restart discards the exchange. Use authenticated pairing to
  resume a committed approval.

This is the isolated home fixture. Review the short comparison, publisher
trust, operating limits and interruption behavior before any home deployment.

### Limited pairing and a separate upgrade

[B4](implementation-plan.md#b4) adds one reader to the first writer's
history. The [browser controller](../../client/pairing.ts) uses the
[signed root](#first-enrollment), the same experimental encryption
provider and the same compact array encoding as the writer.

1. **Request.** Transfer the signed enrollment and sealed recovery package
   between screens. The signed-in applicant checks the account and compares
   the root digest with `POST /pairing-root` before storing anything. Use
   a separate local password. Generate four new key pairs and sign the
   ten-minute request with the service, record and approval keys, each
   under its own role. The request names the instance, account, history,
   generation, root digest and new enrollment. Persist private material
   in the [vault](../../client/vault.ts) before submitting the request.
2. **Compare.** The writer verifies the exact submitted request. It seals
   the current settings and first accessible day in the account zone.
   The signed offer binds a digest of this randomized envelope and a fresh
   challenge encrypted to the applicant. Each screen computes the same
   [comparison fingerprint](../../client/exchange.ts). Check it independently.
   Show the writer the target, day and exposure of indicators, scoring,
   recommendations and settings. The applicant signs a separate answer
   derived from the decrypted challenge and offer. The writer verifies it.
3. **Approve.** Retain the comparison and answer across restarts. Look for
   the saved signed approval before retrying. An uncommitted approval needs
   fresh local authentication, an unexpired exchange and the same calendar
   day. After expiry, replace an unapproved request with fresh keys and
   compare again. Deliver the signed configuration only after confirming
   approval. The applicant checks the signed chain, exact configuration
   digest, recipient and decrypted settings before committing activation
   locally. The personal save callback now receives a provisional grant.
4. **Deliver.** The writer fetches its own copy by operation ID. It verifies
   the record and uses the assigned day inside the encrypted observation.
   [Delivery](../../client/delivery.ts) withholds earlier or unclassifiable
   content. Each eligible key gets a new signed copy bound to the grant,
   recipient and original receipt. Keep the operation and copy in the vault
   until the matching receipt. After restart, resume without a caller-supplied
   operation. The reader verifies both signatures before opening the record.
5. **Upgrade.** A separate request signed with the applicant's approval
   key leaves the boundary intact. A full peer can sign the upgrade after
   fresh local authentication. Alternatively, sign in again after approval
   and unlock the matching recovery package locally. The service requires
   a login within five minutes and a recovery signature for this path.
   Both paths bind the original grant and exact upgrade request. Recovery
   can distribute earlier keys from encrypted backup copies. The service
   receives no recovery secret.

Each `POST /pairing` action, including reads and retries, signs a new
[session challenge](../../server/sessions/DeviceChallenge.cs) over the
scope, target and action digest. The [service](../../server/sessions/Pairing.cs)
checks the [key role](../../server/sessions/PairingProof.cs) and serializes
changes with [device blocks](#temporary-device-blocks).
It sees device relationships, roles, expiry, approval time, ciphertext
sizes and receipt references. It cannot classify an observation by day.

The [checks](../agents/dev-env.md#limited-pairing) simulate the independent
screen comparison. The caller supplies the current configuration and
source operation IDs. This slice handles synthetic creations, one pending
delivery at a time and one paired reader per browser controller.
[C2](#alternating-writers-and-confirmed-import) adds the return path for
records from that device. [C3](#calendar-and-delayed-delivery) adds
batched delivery and versioned zone changes.
The [protocol](security-protocol.md#interrupted-enrollment) remains a proposal.

### A new phone at noon

A tablet uploaded a red entry at 08:00 and went offline. A laptop approves
a phone at noon. The laptop can fetch its own encrypted copy from the
service, verify the revision, check the phone's grant and supply a new
copy addressed to the phone. The phone can fetch it after the laptop
closes. No simultaneous sync or tablet participation is needed.

1. On enrollment or upgrade, fetch the verified current configuration and
   enumerate available revisions. Process missing copies in resumable batches.
   A peer must itself be an active reader of the revision, possess or fetch
   its key and independently verify the recipient and effective day before
   distributing. Recheck on retries. Deduplicate per record, recipient key
   and grant. Never accept a server-supplied recipient list as authority.
2. Any eligible peer can finish on a later sync. If only the writer holds
   an eligible device copy, wait for that writer or use the recovery copy
   locally after reauthentication. For a limited transfer run recovery on
   a separate trusted client and send only eligible copies. Entering the
   secret on the receiving phone would expose full recovery capability.
   Reserve that path for explicit full recovery. A never-uploaded edit
   needs the original local data or a separate backup.
3. Keep setup pending until configuration is verified. Then allow capture.
   While [delivery is incomplete](security-protocol.md#delivery-and-provisional-results),
   label the result provisional. When the red entry arrives, recompute
   the day. Preserve the earlier result and its provisional label in a
   saved comparison. A hostile relay can hide even the existence of a gap.

### Calendar and write authority

Use the [account calendar](../product/domain-model.md#calendar-days-and-corrections).
Version each signed zone change and apply it prospectively on each client.
Store the assigned day, capture instant, named zone and version inside the
encrypted revision. Freeze the grant date at approval in the verified
account zone. Check the approval instant and calendar against known state
on distributing peers. Defer ambiguous approvals across concurrent zone
changes. A limited approver must never delegate an earlier day than its
own grant. If a westward change would require this, use a capable peer
or recovery to approve the full authorization day.

In the [Berlin to New York example](../product/user-journeys.md#record-offline-during-a-time-zone-change),
preserve April 1 on upload, retry and recovery import. Show the difference
when the change arrives. A move to March 31 requires access to both dates.
If a limited device's new local account day precedes its grant, explain
the restriction and offer a history request. Never silently change the day
or save an out-of-scope observation.

Check [both sides of a correction](decisions/008-device-identity-and-recovery.md#date-corrections)
at creation, import, receipt, retry and key distribution. Readers validate
the author's grant at the referenced state separately from their own.
Use opaque expected parent identifiers for conditional updates at the
service. Verify the signed ancestry locally before applying changes.
A server cannot validate encrypted dates.

| Change by a full-history laptop | Phone authorized Tuesday |
| --- | --- |
| Monday entry uploaded Tuesday | No Monday key. |
| Monday moved to Tuesday | A new, self-contained Tuesday revision. No Monday key, old text or edit trail. |
| Tuesday moved back to Monday | A separately encrypted signed removal for Tuesday readers. Remove the entry and recompute. No replacement day, content or key. |
| Retry of the phone's earlier Tuesday edit | The stale parent fails. Keep the edit for review. Never recreate the entry or send a replacement key. |

A peer with access to both sides verifies the transition and signs the
limited view or removal referencing the old visible revision where
applicable. Require that attestation when the reader cannot inspect both
sides. Never let a limited writer attest to a hidden date. Hold unverifiable
changes. Keep removal markers through replay, catch-up and restore.
Previously disclosed data cannot be recalled.

Use distinct identifiers for repeatable taps and target one event on undo.
For daily selections transmit the intended state against the observed
version. Coalesce equal outcomes. Keep conflicting edits for explicit
resolution, including concurrent indicator edits. A deletion prevents
automatic resurrection. Recompute affected days without rewriting earlier
comparisons or filling gaps with invented observations.

### Personal indicators

The [home client](../../client/home/first-browser.ts) sends indicator
definitions, favorites and preferences for recording and daily prompts
through the encrypted edit queue. Normally the account calendar assigns
the current day to each new setting. If a time zone change moves that day before
the paired phone's fixed boundary, [share the new setting](../../client/enrollment.ts)
from the phone's first eligible day. Observations and earlier settings
keep their original dates. The phone gains no additional history access.

Pairing sends only the [current settings](../../client/indicators.ts)
in the approved encrypted snapshot. Each definition carries a random
indicator identifier. Its version is the operation that created it.
An edit supersedes only the versions the editor saw. A change of time
zone before pairing can leave a superseded definition inside the grant
and its replacement outside it. A new snapshot lists the identifiers of
superseded versions eligible for delivery on or after the first day.
This keeps partial delivery and replay from reviving those versions.
The list contains no earlier identifiers or definition contents. The
[configuration size limit](../../client/delivery.ts) still applies.
Existing snapshots remain readable and keep their original contents.

When a definition arrives before its predecessor, keep it and its
descendants in encrypted storage. [Continue recording](../agents/dev-env.md#interrupted-indicator-delivery)
with the last connected definition and mark the result provisional.
Recompute the choices when the missing edit arrives. Versions established
by the approved snapshot need no earlier history. A new approval must
wait for missing definitions so it cannot mark a delayed edit as superseded.

An eligible edit imported after pairing can share a parent with a
replayed approved definition. Use that reference to recognize the two
alternatives even if the earlier definition is outside the grant.
An explicit resolution can settle the imported branch without that
earlier definition when all visible branches, including the approved
one, lead to the same version. Count only replacements whose named
versions are known. No additional history is requested.

Keep verified definitions from a completed recovery available even when
the archive withholds a limited author's earlier setting. Live delivery
cannot supply that generation. The archive remains provisional in that case.

Keep concurrent definitions for explicit resolution. Coalesce identical
definitions. If separate indicators have the same name, require a rename
before recording. Order favorites independently of those definitions.
Use the latest rank for each indicator and the operation identifier to
break a tie. A new rank exceeds those already observed. Disconnected
devices with different clocks may disagree about which star came last
until they exchange changes.

Use the same ordering for the account's choice between holding and
single tap. Default to holding. Include only the current choice, rank
and operation identifier in the encrypted settings at pairing. A new
choice leaves earlier observations and favorites unchanged.

The [daily prompt](../agents/dev-env.md#offer-the-daily-check-in) has a
separate rank. It defaults to off. Save the selected enrollment identifier
or an explicit off choice in the encrypted settings. The preference grants
no rights.

Keep the last three offered dates inside the local encrypted vault so
a restart or a time zone change across midnight cannot repeat the offer.
No offer goes into the upload queue. A failed marker write leaves manual
access available. Only an explicit answer or skip can reveal the result.

An [observation](../../client/offline.ts) stores its own name, color and
mode. Older unconfigured breaks remain green events. Equal daily selections
count once. One row shows each distinct name and color captured for that
attribute on the same day. Deselecting clears the observed identifiers for that indicator
and day. A later selection survives replay. The
[paired check](../agents/dev-env.md#personal-indicators) verifies both
visible results and the fixed history boundary.

The [capture check](../agents/dev-env.md#quick-capture-and-undo) also
compares the ordinary lists by operation after undo and replay. Undo
targets the selected active event even when two timestamps match.
Recovered entries remain read-only. Daily attributes use the toggle.

## Membership and synchronization

Sign the public role and encrypted grant details together. Provide the
details to validating peers and recovery separately from observation keys.
Use [the conflict protocol](security-protocol.md#concurrent-device-changes)
to verify authority at each parent and preserve every valid revocation.
No timestamp or delivery order can settle conflicting rights.

| What the client knows | What may leave the device |
| --- | --- |
| Unchanged authentic state | Authorized uploads and key copies may continue. A hidden change remains possible. |
| Verified revocation with a consistent successor | Only newly authorized distributions, excluding revoked readers. Rebuild pending attempts for the new state. |
| Missing proof, rollback or unresolved branches | No personal uploads, key deliveries or approvals. Keep the queue encrypted and local work available. Allow security review and resolution. |
| Two competing recoveries | Apply the same restrictions. Never combine readers. Require one fresh enrollment through confirmed recovery covering all branches. |

- **Block.** Serialize all changes to protected groups for the account.
  Apply both last-device checks and the exact proof rules in
  [ADR-007](decisions/007-device-revocation.md#who-can-change-device-access).
  Check blocks on reads, writes, reset proofs and approvals. A block leaves
  cryptographic membership unchanged. A colluding operator can bypass it.
- **Revoke.** Advance the signed membership state. Exclude removed keys
  from every new distribution. Fresh per-revision keys implement rotation
  without a shared day key. Sign a device confirmation only after persisting
  the new state. Show initiation, confirmed devices and pending devices.
- **Reconnect.** Bind the sync session to an enrolled key using a fresh
  challenge. Check session, device authority and available state before
  each ordinary sync read and write. The [recovery path](security-protocol.md#recovery-without-an-enrolled-client)
  has separate permissions. Recheck the state at dispatch, including on
  background retries. A previously transmitted copy cannot be withdrawn.
- **Commit.** Use the [transaction and retry rules](security-protocol.md#commits-and-retries).
  Only a capable client can compare two encrypted attempts for the same
  operation. An acknowledgment establishes neither complete delivery nor
  global freshness.
- **Remove.** On voluntary retirement follow the [confirmation and last-device
  rules](decisions/007-device-revocation.md#removing-the-current-device).
  Persist the intent, stop sends, retry revocation and sign-out idempotently,
  then finish scoped local cleanup on restart. Remote revocation preserves
  the encrypted queue. Import only with user confirmation after fresh
  enrollment to the same history, checking both dates and operation identities.

An unchanged authentic state permits alternating sync. A malicious relay
can [suppress a revocation](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.9)
indefinitely. An unaware writer may then send readable updates to the old
device. Replaying a known superseded state must fail even after restart.
A missing confirmation cannot distinguish suppression from disconnection.

### Temporary device blocks

[B5](implementation-plan.md#b5) applies the
[two last-device rules](decisions/007-device-revocation.md#who-can-change-device-access)
at the service. A signed-in user can call `POST /devices` even with the
vault locked. The response identifies the instance, account, history,
generation and root digest. It lists each enrollment ID, full-history
status and block status. Never use this list to grant a content key.

The [service](../../server/sessions/DeviceAccess.cs) takes an exclusive
[account row lock](../../server/migrations/008_device_access.sql) for a
block, return or pairing change. It reads the grants **after** acquiring
the lock and holds it through commit. Uploads and their retries take a
shared lock. The initial grant counts as full. Each
[additional reader](../../server/migrations/007_multiple_pairings.sql)
counts once the service has the signed configuration. Only a separate
upgrade counts as full. The service cannot observe local activation or
whether an offline device is still available. Keep one unfinished exchange
through configuration delivery. Scope every delivered copy to its reader.

For `POST /device-access`, sign in again within five minutes and after
the target's enrollment or pairing approval. The [client](../../client/device-access.ts)
sends the action, scope, target, actor and a single-use session challenge.
An account-only block needs no device signature. Check that another
unblocked device remains and, if the target has full history, that another
unblocked full-history device remains. A last-device block additionally
requires the target's freshly unlocked approval key or the recovery
authority opened locally from the saved document and encrypted package.

To lift a block, sign the exact request and challenge with a different
unblocked device's approval key or the recovery authority. Only recovery
can lift the first block when all devices are blocked. Issue this challenge
only for an already blocked target. On return, discard outstanding
challenges for that account so earlier proofs cannot resume sync. After
a lost response read the list again before attempting another change.

The [tests](../agents/dev-env.md#device-blocks) cover blocked reads,
deliveries, approvals, writes and device reset proofs. A temporary
block preserves grants, keys and encrypted local work. An operator can
bypass it. A [permanent removal](#permanent-device-removal) also changes
future key distribution.

### Permanent device removal

[B7](implementation-plan.md#b7) implements [ADR-007](decisions/007-device-revocation.md)
for one writer and a linear sequence of signed removals. A signed-in
browser reads `POST /revocations` with an empty object. It receives
public requests, approvals and completed upgrades for configured peers,
the ordered changes and confirmations of the latest change. This reveals
device relationships, public keys, roles and timing. Configuration
ciphertext, key copies and recovery secrets stay out of the response.

The [client](../../client/revocation.ts) checks the signatures against
the trusted root. Each removal names the instance, account, history,
generation, root digest, target, signer, preceding digest, start time
and digest of a fresh session challenge. The first predecessor is the
root digest. Each subsequent digest covers the complete signed array.
Time is for display only. Another full-history device can revoke a
full-history reader. Either kind of device can revoke a limited reader.
Require a fresh local unlock of the approval key or use the saved content
key and matching recovery package to sign locally.

The [service](../../server/sessions/Revocations.cs) rechecks authority
and the predecessor under the account lock. A stale request must refresh
before submitting a new proof. The [migration](../../server/migrations/010_device_revocation.sql)
preserves old grants and copies, enforces append-only removals and drops
the removed device's reset challenge. No unblock can reinstate it.
The next change clears confirmations. The browser persists verified
changes in its encrypted vault before confirming with its service key.
Recovery with a locked vault can add a public digest to that vault's
metadata. It only restricts future sync. Show the latest signed start
time, removed devices and each remaining device's pending or confirmed
status. A missing confirmation says nothing about connectivity.

Before each upload, key delivery or pairing retry, check the available
history against the local digest. Reject rollback or an invalid chain.
For each pending operation prepared under an earlier state, the
[writer](../../client/writer.ts) opens the exact intent and replaces
the attempt locally with fresh encryption before dispatch. Preserve
the operation ID and assigned day. Check the vault and attempt again
before sending. Accept a matching earlier receipt after a lost reply.
The [pairing controller](../../client/pairing.ts) excludes removed
recipients even when presented with authentic older grants.

Remote revocation leaves encrypted work on the missing device. For
voluntary removal, review the queue and explicitly consent to losing
unsent edits. Sign in again within five minutes and after enrollment.
Unlock the local approval key again. Removing the last authorized or
last full-history device also requires a warning and a local recovery
signature. The [vault](../../client/vault.ts) freezes the reviewed queue
with the signed intent. The service commits retirement and sign-out
together. After interruption, sign in again and resume. Match the exact
signed retirement or retry with fresh proof. If remote revocation won,
keep the edits available locally. After confirmed sign-out, delete only
this enrollment's vault and queue in one transaction. Other accounts
stay intact. Physical erasure of old copies cannot be guaranteed.

The [tests](../agents/dev-env.md#permanent-device-removal) demonstrate
the [withholding risk](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation).
An unaware device can continue to expose edits indefinitely. A lost
or rolled-back local vault also loses its evidence. For multiple writers,
see [peer sync after removal](#alternating-writers-and-confirmed-import),
[total loss](#content-recovery-and-fresh-start),
[competing signed histories](implementation-plan.md#b9) and
[confirmed import after fresh enrollment](implementation-plan.md#c2).

## Password reset

The [B6 service](../../server/sessions/PasswordReset.cs) accepts either
[recovery path](decisions/006-local-account-recovery.md#forgotten-passwords)
without a session. It applies the registration password policy and uses
Identity to hash the new password. The [transaction](../../server/migrations/009_password_reset.sql)
locks the account before its sessions. It commits the password, advances
the session generation and deletes that account's sessions and outstanding
challenges together. No reset issues a session or changes a device grant.

### Single-use account code

Send the account ID, code and new password to `POST /reset-code`. Only
the first matching request can install a new password and a replacement
verifier. The response carries the new random 32-byte code once. Keep the
original verifier for the [registration commitment](#first-enrollment),
including retries before activation. Once replaced it can never redeem
again. Store only digests of the code bytes, separate from content recovery.

If the reply is lost, try the new password. If it works, confirm that
password at `POST /recovery-code` to invalidate the missing code and
issue another. Require a live session from a sign-in within five minutes
and after the most recent replacement. Another interruption requires
another sign-in. If the reset never committed, the old code still works.
The [client](../../client/session.ts) asks the user to keep the old
document for its content key and offers device review after sign-in.

### Fresh device approval

The [client](../../client/enrollment.ts) requires the local password
again, even on an unlocked device. It requests a one-minute challenge at
`POST /reset-challenge` and opens the separately protected approval key
for this action. The signature covers the reset purpose, instance,
account, history, generation, root fingerprint, device, challenge and
new password encoded as hexadecimal UTF-8 bytes. Keep the request and
signature out of logs. Neither the local password nor the content key travels
to the service.

Only a configured, unblocked enrollment can hold a usable challenge.
Blocking it or requesting a new challenge invalidates the previous one.
`POST /reset-device` checks the current grant and signature under lock,
then consumes the challenge with a final expiry check. A failed signature
also spends the challenge. This path leaves the account code unchanged.
After either reset, offline work remains available with a local unlock.
Sync requires a new sign-in and fresh device proof.

The [checks](../agents/dev-env.md#password-reset) trust the client to
request fresh local input and the service to verify signatures. They
cannot attest to either on a compromised host. The four routes share a
separate provisional limit of 30 requests per minute per address and
process. Someone who knows both identifiers could interrupt an attempt
by requesting a newer challenge. Review throttling across instances
and protection of diagnostics before deployment.

## Content recovery and fresh start

The [B8 client](../../client/recovery.ts) offers two explicit actions.
Both require a session established after enrollment and within five minutes.
Ordinary sign-in, a password reset and an empty device list leave membership
alone. See [ADR-008](decisions/008-device-identity-and-recovery.md#loss-of-all-trusted-device-state).

1. **Recover available records.** Read the encrypted package and signed
   evidence at `POST /recovery-state`. Match the saved document to the
   first root of this history. Verify each generation, grant and removal,
   including any previously observed digest. Sign a one-time challenge
   for `POST /recovery-read` with the recovery authority. Preview up to
   two records locally. Warn about gaps and loss of device access.
   Confirmation keeps the history, account code and recovery keys.
   Generate four new device keys and rewrap the recovery package for
   the new generation under the saved content key.
2. **Start a separate history.** Explain irreversible loss first.
   Require a separate choice, generate a new history and document, then
   check selected parts of both secrets and ask for final confirmation.
   The new authority signs only for the new history. No old device keys,
   pending edits or restored records are transferred into it. The account
   password stays valid and the new account code replaces the old one.

Before dispatch, the [vault](../../client/vault.ts) stores the fresh
identity and signed transition separately under the new local password.
The transition binds the action, account, previous history, generation,
root, removal tip and grant digest to a random identifier, the new root
and a digest of the verifier field. For same-history recovery the field
is all zeroes and has no reset function. A second signature binds a
fresh challenge to that transition and enrollment.

The [service](../../server/sessions/ContentRecovery.cs) checks the proofs
and parent under lock at `POST /recovery-commit`. One
[transaction](../../server/migrations/011_content_recovery.sql) archives
the old evidence, replaces the active root, closes old grants and pairing
requests and invalidates every session and challenge for this account.
The original registration commitment remains spent. Existing encrypted
revisions and operation receipts stay under their original history.
Reject reuse of known device identifiers and public keys. A returning
profile can explicitly archive its old vault before requesting a fresh
limited enrollment. Old queues remain separate.

After an interruption, sign in again and compare the entire saved
transition with the current evidence. If it never committed, confirm
before resending it against the same parent. A changed parent requires
another review. Verify subsequent changes before activation. Each
restore request signs a new challenge, the cursor and the active
enrollment. The browser checks signed records and recovery copies,
then seals the recovered keys and contents under the new vault key in
the same IndexedDB transaction as the checkpoint. Compare the preview
receipts with the restored batches and report how many are missing.
A public digest scoped to the history retains evidence of removals
even after a cancelled preview. The browser stores neither document secret.

The [recording screen](../../client/capture.ts) reads recovered breaks
from the unlocked enrollment's sealed archive. Recovery checks the
authenticated parent binding and stores the source generation and grant
type with each revision. The encrypted checkpoint records the row count
and last operation. New checkpoints also bind the ordered operations and
receipts with a running digest, independent of how the service pages them.
An unfinished page, missing preview receipt or failed inventory check
keeps the archive out of the list and marks it provisional. Explicit resume
replays checkpoints without a count and retries missing preview receipts
from the beginning. A reply cannot skip or replace a previously saved receipt.

For a completed checkpoint, explicit resume repeats the offline inventory
check after verifying the document and current device authority. An intact
archive needs no revision download. For missing or unreadable rows, read
verified pages from the beginning through the saved last operation. Exclude
new writes from the current generation. Require every surviving receipt,
the original count and last operation, and the digest when present.
An older count-only checkpoint can identify a deleted final row by its
cursor. A deleted interior row without a digest stays unresolved.

Seal replacements locally. Commit only the affected rows in one transaction
if the vault and archive still match the inspected state. Leave the active
queue, membership and checkpoint unchanged. An incomplete reply leaves the
gap visible. An interrupted repair can restart from the beginning with the
same document. Neither case starts another recovery or a fresh history.

The [offline view](../../client/offline.ts) applies moves and undos
within each original generation. It withholds ambiguous chains and
keeps unrelated verified breaks visible. The archive authenticates a
limited author's grant but lacks the first day saved on the approving
device. Show those captures as provisional and withhold chains changed
under that grant. The [service](../../server/sessions/Revisions.cs)
rejects corrections across generations. Earlier generations are read-only.
Their operations stay out of uploads, peer distribution and current corrections.
A separate fresh start cannot read this archive.

The [checks](../agents/dev-env.md#content-recovery-and-fresh-start) use
the test encryption provider and a single committed chain. Finishing the
available batches cannot establish completeness or detect every withheld
update. A lost local checkpoint removes its rollback protection. Old
copies remain readable with their original keys. The service relies on
the trusted client for consent and document checks. A recent account
login can replace the active history but cannot open the earlier one
without recovery material. See the [separate portable archive](#signed-user-archives)
for isolated, read-only restoration.

## Competing device changes

[B9](implementation-plan.md#b9) applies the [conflict rules](decisions/007-device-revocation.md#conflicting-device-changes)
to the current single-writer client. The [enrollment controller](../../client/enrollment.ts)
accepts a signed path through `observeConflict`. After local unlock,
`conflict` lists the branch tips, revoked devices and suspended proposals
for this account, explains the pause and offers the next recovery step.
A tip identifies the last verified change on one branch. Local edits
remain available under the previous grant. The full log and notices
belong to F-023.

The [client](../../client/conflicts.ts) verifies the signed root scope,
configured grants, signer and predecessor at each step. A competing
limited grant names the applicant request and parent. A dependent grant
must follow its signer's grant. These proposals can suspend distribution
but cannot complete a pairing. Recovery proposals use the signed
[recovery transition](#content-recovery-and-fresh-start). Replaying a
known change cannot replace a sibling. A new sibling can reopen a
resolved conflict.

The [vault](../../client/vault.ts) retains evidence digests and exclusions
inside the encrypted snapshot. During a conflict it also exposes public
tips, device identifiers and excluded public keys to the local recovery
path. An encrypted checkpoint blocks dispatch if installing the restricted
snapshot fails. A Web Lock per service origin and account orders evidence
updates with dispatch across tabs and workers. Each send rechecks
IndexedDB. Discard prepared deliveries and unfinished approvals. Keep the
encrypted queue and the existing local grant.

- **Surviving peer.** Review the complete sets and unlock the approval
  key again. The peer signs the current service parent, grant digest,
  sorted branch tips, removals and suspensions. A separate signature
  binds the request to a fresh challenge. The [service](../../server/sessions/DeviceResolution.cs)
  rechecks the signer, committed parent, grants and exclusions under the
  account lock. A limited peer cannot remove a full reader.
  [Migration 012](../../server/migrations/012_device_resolution.sql)
  advances the tip, clears stale confirmations and challenges, and
  abandons unfinished comparisons. Recheck the committed chain even
  after losing the reply. A fresh pairing needs a new identity.
- **No survivor or competing recoveries.** Sign in again and use the
  saved content key to confirm a new recovery covering every known tip
  and exclusion. Even a proposal that already committed cannot settle
  the conflict. Neither candidate supplies the replacement identity.
  Keep the old encrypted queue separate for [confirmed import](implementation-plan.md#c2).

Before the first resumed send the [writer](../../client/writer.ts) opens
each queued attempt, checks its operation and source, and replaces stale
encryption for the verified tip. An interruption leaves dispatch paused.
Only the committed chain can supply receipts. Check the recipient and
grant again before sending a key copy.

The [tests](../agents/dev-env.md#competing-device-changes) inject signed
siblings into independent profiles. The service commits one chain and
checks the exclusions it knows. It cannot independently establish the
completeness of another browser's evidence. Losing site data loses the
local pins. The [withholding risk](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation)
and the limits on previously disclosed keys still apply. The test worker
checks admission to dispatch without access to vault keys. The service
worker retries an actual transaction. No background unlock is required.

## Offline recording and restart

The [C1 client](../../client/capture.ts) opens locked, including after a
cold start. The [service worker](../../client/shell.js) installs a complete
set of static files with content digests. It serves only exact listed GET
requests from its own version and ignores requests with authorization.
The setup page, service requests and responses never enter that cache.
An update waits for the previous worker's tabs to close. As with all web
updates, this still requires a [trusted publisher](#trust-and-deployment).

Local unlock runs in the window. No worker receives local passwords or keys.
Explicit lock and switching accounts invalidate open tabs. Leaving a page
clears that page. The recording screen locks after five minutes of inactivity
and rechecks the deadline when returning from suspension.

Each [break](../../client/offline.ts) has its own operation ID. Undo adds
another operation referencing the first and retaining its assigned day and
calendar. The [writer](../../client/writer.ts) stages the same serialized
intent for the local record and the encrypted revision. The vault seals
them separately with distinct purposes bound to service, instance, account,
history, generation, enrollment and operation. An IndexedDB transaction
adds both rows after checking the unlock and vault. Confirm only on
completion. Lock aborts a live transaction. A commit already in progress
can finish, but a stale callback cannot show content in the new session.
An authenticated receipt clears only the pending attempt. Device retirement
deletes both stores' rows for that enrollment.

The [checks](../agents/dev-env.md#offline-recording-and-restart) use synthetic
first writers, a fixed calendar and the experimental encryption adapter.
The static TypeScript screen exercises the offline boundary before the
[SvelteKit application](decisions/001-clients.md). It reads the local
log on unlock and after a save. It does not sign in or sync in the
background. Test authenticated retries separately with the
[enrollment controller](../../client/enrollment.ts).

The [integrated home check](../agents/dev-env.md#home-test-instance)
continues after first activation. The [SvelteKit client](../../client/home/first-browser.ts)
offers local accounts by their existing vault keys for the configured
service. These identifiers help select an account. They grant no access.
After local unlock, verify the instance, selected account and full grant
before showing the protected list. Pending setup cannot unlock history.
Read each pending status from the same local transaction as the records.
This first-browser check uses the [test encryption adapter](../../tests/interop/web/hpke.mjs)
for Hybrid Public Key Encryption (HPKE), base mode with sequence zero
only. First setup suggests the browser zone. The encrypted pending setup
retains the chosen account zone through activation retries. Existing
accounts without a saved calendar keep the previous Berlin default.
This check does not establish production readiness, phone pairing or delivery.

The browser can decline persistence while still accepting writes.
Eviction or clearing site data can remove the shell, keys and unsynced
work together. Distinguish an aborted save from a list read that failed
after commit. In the latter case, lock and ask the user to reopen and
check the list before recording again.

## Alternating writers and confirmed import

[C2](implementation-plan.md#c2) covers two browsers in one generation.
After pairing, either browser can record offline. The signed-in, unlocked
page calls [`syncBreaks`](../../client/sync.ts) in the foreground. Each
client can finish its turn while the other browser is closed.

- **First device to paired device.** Upload parents before their changes.
  Use the [verified pairing](#limited-pairing-and-a-separate-upgrade)
  for individual copies and the [encrypted relay](#calendar-and-delayed-delivery)
  for foreground catch-up. Check the current grant and removals again
  before dispatch.
- **Paired device to first device.** A paired writer signs its own
  enrollment ID and the digest of the approval or upgrade used for the edit.
  For these creations the digest occupies the field left empty by the first
  writer. Alongside its own retry copy and the recovery copy, the writer
  signs a separate key copy for the first enrollment. The service proof
  covers all four arrays. [One insert](../../server/migrations/013_paired_revisions.sql)
  keeps the existing uniqueness constraint on account, history and operation.
  A temporary block on either enrollment pauses this upload. The
  [service](../../server/sessions/Revisions.cs) requires a fresh proof from
  the available first device for `POST /sync`. It returns
  only paired records and their addressed copies for this generation.
- **Between paired devices.** Once the first device has supplied the
  original approval days, it can stay offline. A full reader uses the
  [encrypted relay](#interrupted-transfer) to send eligible history to
  other active peers whose approval days it knows. A limited writer can
  send its own [committed edits](#limited-author-delivery) to a full
  reader. It cannot supply history or attest to a hidden move. These
  paths also work after permanent removal of the first device.
  [Unresolved changes](#competing-device-changes) still pause uploads.
- **After permanent removal of the first device.** The signed root still
  identifies the generation. The [writer](../../client/writer.ts) uses the
  exclusions saved in its encrypted vault. It replaces queued attempts
  that still address the removed device, even at the current membership
  revision. The proof covers the record, writer copy and recovery copy.
  The service checks the peer, grant and membership under the account
  lock. It rejects a first-device copy, a write by the removed device
  or a request from that device to read paired records.
- **On receipt.** Check the author and signed state at the recorded revision.
  The first device retains the approved day in its encrypted vault so it can
  check delayed writes after an upgrade or removal. Keep historical writes
  from before removal. Reject a later write or an unknown grant. The
  [local log](../../client/offline.ts) rejects different edits under one ID.
  An undo must reference a break on the same assigned day and calendar.
  Apply new records in one transaction. Replays retain the undo.

For a [returning phone](../product/user-journeys.md#find-a-revoked-phone),
verify the removal, unlock and archive the previous vault, generate new
keys and repeat pairing. The old encrypted queue stays separate. Declining
import makes no request. On explicit confirmation, `importBreaks` checks
the archived identity, instance, account, history and generation, the grant
at capture and the replacement's verified day boundary. Skip edits made
after a known removal and out-of-scope days before disclosing operation IDs.

The new device signs a [receipt lookup](../../server/sessions/Pairing.cs)
for each eligible operation missing locally. The relay learns which IDs
the device checks. It returns an opaque digest or an empty result. A match
to the retained attempt restores the local record without an upload.
A mismatch stops the import, even for an edit that appears stale.

Sync the replacement first. A receipt lookup by operation ID cannot
discover another device's undo under a different ID. After checking
receipts, read the local log again under the write lock. A committed
change takes precedence over a competing pending change. If both
devices undid the same break, keep the synchronized undo and leave
the phone's unconfirmed undo in its encrypted archive for review.
Skip changes that depend on a stale edit as well. Conflicting committed
changes, invalid targets and different edits under one ID still stop
the import. Re-encrypt independent missing edits under the new grant
with their original IDs. Commit the new local records and pending attempts
together. Repeating confirmation skips identical records already present.

The [checks](../agents/dev-env.md#alternating-writers-and-confirmed-import)
exercise the browser controller and a disposable service. The recovery
archive authenticates a paired author's grant and removal history. It
lacks the original device's local day binding for an independent date
check. Include the [local Android roles](../agents/dev-env.md#supplemental-delivery-and-android-roles)
and record this limit during acceptance.

## Calendar and delayed delivery

[C3](implementation-plan.md#c3) exercises [the offline journey](../product/user-journeys.md#record-offline-during-a-time-zone-change)
with synthetic breaks. The first device can change the account zone.
It sends the new zone, version and random calendar reference inside a
signed, encrypted summary. Other devices apply a later verified version
to future captures. They retain the original approval day. Capture takes
the displayed calendar before entering the local write queue. A concurrent
update cannot silently change the day. The [recording page](../../client/capture.ts)
offers an explicit move when permitted. The
[home history](../../client/home/src/routes/LocalHistory.svelte) also
offers this correction for an event when its assigned day differs from
the day in the verified zone. The [controller](../../client/enrollment.ts)
checks the current event, proposed day and grant again under the local
write lock. Daily selections and recovered read-only entries have no move
action. The [paired check](../agents/dev-env.md#correct-an-assigned-day)
compares both visible lists after restart and retry.

### A change to an existing break

Each move or undo has its own operation ID. The signed attempt appends
the expected parent's 16-byte ID to its random 16 bytes. The encrypted
intent names the same parent. The [service](../../server/sessions/Revisions.cs)
checks the account, history and generation. A [unique index](../../server/migrations/014_revision_parents.sql)
allows one successor. A stale write gets a conflict without another
writer's receipt. Earlier undo records keep their encrypted target.
Retrying a pending earlier undo binds that target to a fresh attempt.
The service cannot infer parents for previously committed undos.

The [local log](../../client/offline.ts) checks ancestry and the source
day before applying a change. Check the writer's original grant on both
days. Hold a stale local sibling for review. A full reader applies
[both visibility rules](#calendar-and-write-authority) for the recipient.
An authorized reader derives the original time and zone from the visible
parent chain. An arrival includes the new day, calendar reference,
operation and original indicator meaning without the hidden ancestry.
A withdrawal refers to the last visible version on its visible day.
Neither exposes the hidden day or its key. A full upgrade requires the
matching complete move before closing the gap. A previously shared copy
cannot be recalled.

### Limited author delivery

The [pairing service](../../server/sessions/Pairing.cs)
accepts a signed `pair-authored` read from an available limited writer.
Each page returns up to 16 of that writer's signed records and its own
device copies for the same account, history, generation and approval.
The first device can be authorized and offline or permanently removed.
A copy addressed to it does not prove that it forwarded the edit.

On ordinary sync the [writer](../../client/transfer.ts) skips temporarily
blocked recipients without recording a delivery. It reads the pages
for available full readers even if its upload queue is empty.
It checks each changed page and
[addresses a copy](../../client/delivery.ts) of each eligible record key
to the current full grant. It sends the original signed records and new
copies through the encrypted relay. Only acknowledged pages can be
skipped. A new random operation ID can shift earlier pages.

The full reader verifies the sender's membership at the signed envelope
revision and the author's membership at each recorded revision. It checks
the recipient grant, record and copy signatures and the committed receipt.
The receipt lookup links that reader to the operation at the service.
Check the assigned day and both sides of a move against the approval
day supplied by the first device. A missing binding leaves a gap. If
the binding arrives on a later page, the reader still needs another
delivery of the edit, for example through the first device's history.
An authored message cannot complete a summary. The reader uses operation
IDs to deduplicate edits already forwarded by the first device and to
apply a later undo to its original target.

Update the service and both clients together. Earlier versions require
first-device removal for this delivery path.

### Interrupted transfer

The first device keeps the approval days in its encrypted vault across
successive comparisons. It can pass these bindings to a verified full
reader. That reader can supply missing history while the first device
is offline. A limited reader can ask for specific missing operations.
The supplier independently checks the current grant and filters its
committed records. It never uses the request as authority.

The [controller](../../client/transfer.ts) sends up to 64 references
per summary page and 16 edits per batch. For this prototype it re-encrypts
eligible views for the specific grant. The full reader attests to the
contents with its record signature. [Individual key delivery](#limited-pairing-and-a-separate-upgrade)
remains separate and refuses moves. Each [envelope](../../client/envelope.ts)
uses a fresh content key, an addressed key copy and a signed membership
reference. [POST /relay](../../server/sessions/Relay.cs) checks a fresh
session challenge, generation, device availability and current recipient
grant. The [inbox](../../server/migrations/015_delivery_relay.sql) is
scoped by account, device and grant. The service sees these identifiers,
parent links on mutations, timing, sizes and positions.

Before distributing history or authored copies, the sender checks the
[device list](#temporary-device-blocks) against the verified history.
It skips temporarily blocked recipients in either grant order and keeps
their delivery checkpoints unchanged. Only the verified grants can
authorize delivery. A block that takes effect after the list was read
can still stop a send at the relay. The next foreground sync checks the
list again and retries outstanding work for available readers.

Before sending the first page of a multi-page summary, the supplier
saves its operation order in the encrypted vault for that grant.
Random IDs can put a new operation anywhere in the local log. On retry
the supplier filters committed records again. If every earlier operation
is still eligible, it keeps their order and appends the new ones. The
encrypted pages include the lengths of interrupted summaries. A successful
send clears the saved order.

A limited writer can upload while a summary from the first device is
incomplete. For multi-page histories the full reader remembers the IDs
of new edits received directly from that writer. It can reconstruct the
earlier list by setting those IDs aside after filtering the current view.
An interrupted send takes precedence. The reader answers a request in
the earlier order only if the position matches exactly. A later ordinary
sync includes the newer edits.

The recipient combines pages by position and page number across authorized
suppliers. It verifies the position by hashing the configuration reference
and ordered pairs of operation ID and day. For each earlier length it
repeats the check on that prefix. Only an exact match closes the earlier
position. Replaying a single page cannot reopen it. The recipient commits
the pages, calendar, records, waiting children, missing IDs and relay
cursor together. A missing edit or parent still keeps the list provisional.
Daily scoring belongs to v0.2.0.

On [foreground sync](../../client/sync.ts), a paired device checks each
individual copy against its grant and signed parent binding. It saves
verified edits and any waiting undos in the same encrypted delivery
state used for history, without advancing the inbox cursor. A missing
parent keeps the view provisional across restarts. The ordinary inbox
read can supply it without a separate lookup. The recipient checks the
target's kind, day and calendar before applying the undo. Duplicate
deliveries keep one operation. Conflicting successors and cycles are
rejected even when an earlier break is missing.

The [checks](../agents/dev-env.md#calendar-and-delayed-delivery) exercise
foreground browser controllers with an experimental encryption provider.
Only a full reader with the approval binding can attest to a hidden move.
Recipients rely on that attestation. A relay can withhold evidence.
An interrupted transfer without a saved order, or one whose earlier
references cannot be reproduced after a grant change, can still need
the exact earlier summary. Changed histories can repeat earlier batches.
The local log is read in full. Saved orders and distinct pending pages
must fit the encrypted vault. The [Android roles](../agents/dev-env.md#supplemental-delivery-and-android-roles)
exercise local delivery. Inbox retention and larger histories remain open.

## Recovery and continuity

To recover, reauthenticate, fetch only the encrypted recovery package
and signed evidence through the recovery path, unlock locally using the saved
secret and verify scope, pinned fingerprint, signed chain and available
checkpoints. Send only purpose-bound proofs. A wrong secret, substituted
package or interrupted recovery leaves existing data intact. Anyone with
the content secret and a matching encrypted backup can decrypt it offline.
Account authentication controls the online workflow. It cannot protect a
stolen backup paired with its secret.

| Surviving evidence | Recovery procedure |
| --- | --- |
| An authorized device retains verified state | Compare branch tips and reconcile before issuing a grant. A limited device can regain full history using the matching recovery key. Keep other valid enrollments. |
| Mutual revocation | Preserve both revocations. Use the [separate recovery path](decisions/008-device-identity-and-recovery.md#recovery-after-mutual-revocation) with a fresh identity and rotate before resuming uploads. |
| All trusted device state is lost | Follow [D-041](decisions/008-device-identity-and-recovery.md#loss-of-all-trusted-device-state). The document authenticates the history root. It cannot establish the latest state. Warn about missing records. Retain the history and start a [new membership generation](security-protocol.md#recovery-without-an-enrolled-client) with one fresh device. |
| No authorized device or usable content key | Explain irreversible loss. Offer a separately confirmed fresh start with new scope, keys and document. Never destroy the old history on a failed attempt or silently import it into the new one. |

For a lost content secret, a full-history device with fresh account and
local authentication can propose a new recovery package, verify a new
document and rewrap every accessible revision. Track missing copies and
interruptions before reporting success. A limited device cannot replace
the recovery authority. If earlier history cannot be recovered, disclose
the gap. Old documents can still decrypt matching old backups. Replacing
a compromised authority requires a separate review of conflicting recovery
claims and hidden updates before implementation.

Keep encrypted user backups with a signed inventory of revisions, removals,
membership evidence and recovery copies. Exclude live sessions and device
private keys. A limited export contains only its permitted view and must
never include a full recovery package. Verify restore into isolation before
merging. Revalidate grants, revocations and removals against local evidence.
Migrate by decrypting on a trusted client and encrypting for the destination
scope after explicit approval. Warn before plaintext export. Delete active
copies and stop redistribution on confirmed deletion. Document backup
expiry and limits on remote erasure before shipping deletion.

### Signed user archives

The [F-017 implementation](../../client/archive.ts) uses a proposed
version 1 format. Both exports need a recently authenticated session, an
unlocked, confirmed full reader and the matching content recovery document.
The [enrollment controller](../../client/enrollment.ts) exposes
`exportArchive(accountId, document, configuration, target?, previous?)`.
Pass the current settings as in pairing. The vault supplies the verified
calendar when available. Omit the target for a full copy. For a restricted
copy provide the exact limited enrollment ID. An empty ID is invalid.
The result contains the encrypted file as text and, only for a restricted
export, a separate ticket. Keep the ticket private and deliver it separately
to the intended recipient through a trusted channel.

The client uses the existing recovery read proofs to fetch every available
page for this history. It checks signed grants, generation transitions,
removals and confirmations, compares the service device list and checks
local conflicts, pins, receipts and pending edits. A block can stop an
export. It cannot grant access. Recheck membership and access before
returning the file. The service never receives the document or ticket.

| Scope | Encrypted contents | Independent unlock material |
| --- | --- | --- |
| Full | All verified revisions and original device and recovery copies, membership evidence, encrypted recovery packages, known approval days and current configuration. Unconfirmed drafts stay separate. | The original recovery document with its root, fingerprint and content key. Account credentials alone give no access. |
| Restricted | Signed public roots and membership evidence, current configuration, the target's fixed approval day and the permitted edits. No original ciphertext, revision keys, recovery packages or drafts. | A fresh per-file ticket with a random 256-bit secret, root fingerprint, target, approval digest and first day. Possession of this ticket and file permits offline viewing. |

Neither export includes sessions, device private keys or the recovery
document. The recovery authorization key signs both inventories using
the existing P-256 signature profile. The reader matches the first root
against the separately trusted fingerprint, verifies its authority and
checks the complete signed transition chain. An enrollment's record or
approval key cannot sign an inventory. The signed scope includes the
instance, account, history, generation, exporting device, access level and
recipient. The inventory covers the evidence and settings, draft IDs and
an ordered list of operation IDs with SHA-256 digests of the entire rows.
The reader recomputes that list from the file and verifies original
signatures and recovery copies in full archives.

The UTF-8 JSON envelope is an array containing `mood-observer`, `1`,
`user-archive`, a 32-byte salt, a 12-byte nonce and authenticated
ciphertext, with binary fields in lowercase hex. The first five fields
are authenticated as additional data. Web Crypto derives a 256-bit AES-GCM
key with HKDF-SHA-256 from the content key or ticket secret, the random
salt and the three format fields followed by access level and fingerprint.
The sealed object contains `inventory`, `signature` and `rows`. Use the
exact compact JSON encoding in the client. The signature covers the format
fields, the purpose `inventory` and the serialized inventory. File size
and format remain visible. Review the format before interoperability use.

The [history checks](../../client/archive-history.ts) use the approval
digest to find its original day in the protected vault. A previous full
file can supply missing bindings after device loss. Verify that file
independently and compare its committed entries. A new zone never changes
the grant. [Cross-boundary moves](decisions/008-device-identity-and-recovery.md#date-corrections)
become arrivals or withdrawals without the hidden day or version.
If an author's day is unknown, withhold the affected chain and flag the
gap. Without the recipient's day, refuse restricted export. Keep older
opaque observations in the full archive only.

From the locked page choose **Open a read-only archive**. Select the file
and trusted document or ticket in JSON format. The [isolated store](../../client/archive-store.ts)
saves only ciphertext under its digest. Reopen offline with this ID and
the same material. A restore cannot enroll, import, upload, start a new
history or change live records. Compare available local device pins,
verified checkpoints in this reader and saved full files that the document
can authenticate. A different restricted file needs its own ticket after
a restart. A missing known undo could change the list, so withhold the
active view on a checkpoint gap. Even an intact file remains provisional.
An offline reader cannot detect every withheld change or prove freshness.

Files have no enforced expiry. A removed device can keep old plaintext,
keys and previously delivered views. Remote erasure cannot recall them.
Keep replacement writes and new tickets away from removed readers.
Loss of browser storage also loses local comparison evidence. Retain the
original file separately. Live import, deletion and migration require
separate decisions and consent. See the [local checks and limits](../agents/dev-env.md#signed-user-archives).

## Metadata and security review

The [B1 review](protection-review.md) traces what each actor can learn,
including account linkage during a switch. It separates the observed
session traffic from the proposed encrypted relay and identifies fixture
behaviors to exclude from enrollment.

| Audience | Minimum proposed visibility |
| --- | --- |
| Service and privileged operators | Instance and account identifiers, username, credential verifiers, device public keys, status, full or limited role for last-device checks, opaque operation and parent identifiers, recipient relationships, encrypted sizes, network addresses and request timing. These can reveal activity and link edits. |
| Authorized clients | Encrypt calendar settings, grant dates, observation dates, content, derived signals, self-checks and personal labels. Share grant details with authorized validators only. No observation type in a route or content-derived identifier. |
| Operations and diagnostics | Use coarse outcomes and short-lived correlation identifiers. Disable request bodies, authorization headers, query secrets, crash payloads and personal fields in service, proxy and client diagnostics. Inspect backups and [log exclusions](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude) with synthetic fixtures. |

For [F-023](decisions/007-device-revocation.md#personal-security-log), keep
an account-scoped event identifier, category, opaque actor and target,
reported time, reception time and verification result. Distinguish signed
device evidence, service-reported events and locally detected conflicts.
Retain the review list for a proposed 90 days from receipt. Keep unresolved
warnings through resolution and retain required verification evidence
independently of display expiry.

Record approvals, grants, blocks, unblocks, revocations, password changes
and resets, identity links, recoveries, secret changes and conflicts.
Notify every reachable authorized device in-app on these events. Deduplicate
by source and event identity, label delayed notices and retain local review
during restricted sync. Exclude content and secrets even in errors. An
empty log cannot prove absence of changes.

## Evidence still required

[v0.1.0 acceptance](implementation-plan.md#final-acceptance) covers local
fixtures with synthetic data. Keep the independent assessment of a
deployed system separate from the implementation team's own checks.
This assessment has no assigned release.

The [interoperability experiment](security-experiment.md) passed for
the fixed profile and four offline restarts in each of two desktop
browsers. Both declined persistent storage. Treat retention of pending
edits as a separate risk from successful local encryption and unlock.

The [device trust experiment](device-trust-experiment.md#signed-conflicts)
exercised signed conflicts after pairing and recovery. The browsers
enforced restrictions after restart. The service committed one linear
history. The [resolution tests](#competing-device-changes) extend this
to tabs, a worker and database transactions. Repeat on the deployed
desktop and Android clients before personal use.

Run the [local security checks](../agents/dev-env.md#security-protocol-experiments)
alongside the [device checks](../agents/dev-env.md#device-availability-experiment).
They exercise synthetic scenarios. The complete protocol remains untested.

Before personal use, extend the [existing evidence plan](overview.md#evidence-required-before-daily-use).

1. Independently review enrollment, signed history, recovery authority,
   replay handling and key lifetimes. Test substituted keys, malformed
   envelopes, concurrent branches and withheld state on real clients.
   Give a limited and a revoked device all ciphertext, including backups.
2. Run the noon scenario with alternating sessions, missing peers, recovery,
   a late correction, stale imports, lost acknowledgments and rotation
   midway through a long history transfer. Measure bytes, restart cost and
   time to first usable view. Check date changes across midnight and daylight
   saving transitions.
3. Restart desktop and Android browsers offline, with third-party cookies
   blocked and the service unavailable. Test locked tabs, eviction, failed
   writes and the one-tap target after unlock. Repeat with synthetic accounts
   sharing a profile. Verify logout and interrupted retirement.
4. Exercise account isolation on the migrated service, pooled connections,
   workers, retries and restored backups under the actual runtime role.
   Check logs and network captures for synthetic secrets. Rehearse loss of
   all state, an old restore, failed recovery and confirmed fresh start.

Future [mobile shortcuts](overview.md#mobile-quick-actions-and-device-lock)
need separate, revocable recording permissions and protected local writes
without exposing history. Future observer grants must separate submission
from reading. Neither inherits a user's device enrollment.
