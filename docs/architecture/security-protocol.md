# Device and content protocol for a prototype

**Engineering proposal for F-016 through F-018.** Use synthetic data only.
This specifies a candidate for the [security architecture](security-architecture.md).
The [accepted constraints](decisions/008-device-identity-and-recovery.md)
apply independently of the encoding, algorithms and storage design.

The [browser and service experiment](security-experiment.md) exercises
the fixed signed encodings, recipient key copies, retries and offline
restart. Its diagnostic receipt has no role in membership or recovery.
The [device trust experiment](device-trust-experiment.md) separately
starts without preconfigured keys.

## What survives a change?

| Identifier | Lifetime | Check |
| --- | --- | --- |
| Scope | Instance, internal account and encrypted history | Verify all three before opening a vault, accepting a signature or importing an edit. A confirmed fresh start changes history. |
| Membership generation | Initial setup until a recovery that closes the previous membership | A recovery under D-041 keeps the scope but starts a fresh generation. Never infer membership from earlier generations. |
| Membership state | Verified set of signed changes within the generation | Include the current branch tips and every known revocation. A normal grant or revocation changes this state without replacing all identities. |
| Enrollment | One device key set | Bind it to one scope and generation. A different browser profile or returning device generates fresh keys. |
| Operation | One deliberate edit within the history | Keep the identifier across re-encryption, lost responses and confirmed imports. A correction or undo has its own identifier. |
| Attempt | One encryption of an operation | Bind the writer, membership state and expected record parent. A change of state requires a fresh attempt. |

Use independent random identifiers of at least 128 bits for new objects
and challenges. Use SHA-256 digests of verified message bodies to refer
to signed states and records. Never identify an operation by its signature,
timestamp, plaintext hash or position in the relay's feed.

## Encoding and key roles

Test one fixed profile. Require maintained implementations with published
test vectors before adopting it. No algorithm negotiation in a message.

| Purpose | Proposed profile |
| --- | --- |
| Signed objects | [Core deterministic Concise Binary Object Representation (CBOR)](https://www.rfc-editor.org/rfc/rfc8949.html#section-4.2.1) with a single [COSE_Sign1 signature](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.2). Use [ESP256](https://www.rfc-editor.org/rfc/rfc9864.html), P-256 signatures with SHA-256. Protect the algorithm and signer key identifier. |
| Revision and configuration payloads | [AES-256-GCM](https://www.rfc-editor.org/rfc/rfc5116.html#section-5.2) with a fresh random 256-bit key per object, 96-bit nonce and 128-bit tag. Authenticate the encoded public header as associated data. |
| Individual key copies | Single-shot [Hybrid Public Key Encryption (HPKE), base mode](https://www.rfc-editor.org/rfc/rfc9180.html#appendix-A.3) with the P-256, HKDF-SHA256 and AES-128-GCM suite. Use separate recipient key pairs. Authenticate the complete copy with the distributor's outer signature. |
| Recovery package | A random 256-bit content recovery secret protects one versioned package with AES-256-GCM. Bind scope, package identifier and recovery public keys. A replacement package uses a new secret. Never derive it from a password or account code. |

Give each enrollment separate keys for record signing, service challenges,
sensitive approvals and receiving content keys. Protect the sensitive key
with [fresh local authentication](security-architecture.md#account-and-local-unlock).
Keep recovery signing and recipient private keys exclusively in the
encrypted recovery package outside explicit recovery operations. A device
normally holds only their pinned public counterparts.

Use fixed-order arrays. Start every signed body with the application name,
profile version, purpose, scope, generation and signer key identifier.
Reject duplicates, unknown versions, extra fields, excessive sizes and
unexpected key roles before use. Verify signatures against pinned or
authorized keys. A key identifier alone cannot authenticate its owner.

1. **Record.** Add membership tips, operation, attempt and opaque parent
   references to the header. Encrypt the day, zone version, capture instant,
   type and content. Sign the header, nonce and ciphertext including tag.
2. **Key copy.** Bind the record digest, recipient key, grant, current
   membership tips and distributor to the copy. Use the profile and
   purpose as HPKE context and the encoded binding as associated data.
   Sign the binding, encapsulated key and encrypted revision key. A later
   distributor references the original signed record without rewriting it.
3. **Receive.** Verify scope, parent state, signer, target and grant before
   opening. Check the original writer's rights at creation and the reader's
   current grant independently. Apply [date and removal rules](security-architecture.md#calendar-and-write-authority)
   before updating the view. A historical record from a closed generation
   needs an authorized current copy or recovery. It grants no new writes.

The [limits of HPKE](https://www.rfc-editor.org/rfc/rfc9180.html#section-9.7.3)
require separate replay checks. Never reuse a key and nonce to encrypt a
retry. Resend unchanged bytes only if still authorized, otherwise discard
the prepared attempt and encrypt again.

## Enrollment and access checks

After registration, locally bind the document fingerprint to scope,
recovery keys and the first signed enrollment. Pin these before accepting
membership evidence. Commit initial access only after the [two-secret check](decisions/006-local-account-recovery.md#one-recovery-document).
Keep an interrupted setup separate from recovery of an existing history.

| Operation | What the service verifies | What the client must verify |
| --- | --- | --- |
| Request pairing | Signed-in account, unexpired request, fresh public keys and proof of possession | Match the target instance and account. Bind both parties' keys and challenges to this pairing. |
| Approve | Current unblocked approver and one-time request, plus [required authority](decisions/007-device-revocation.md#who-can-change-device-access) | Compare a scan or fingerprint of the complete exchange on both trusted screens. Verify the signed chain to the pinned root, target keys, role, encrypted first day, calendar reference and current configuration digest. |
| Start sync | Live session and signed single-use challenge for the enrollment and generation | Verify the returned state against durable local evidence before giving the relay any new content or key copies. |
| Change permissions | Recheck actor, target, required proofs and protected groups in one serialized account transaction | Verify signed parents and authority for the exact change. Suspend dependent grants on conflict. Never let a block or password reset mint a grant. |

For pairing, have the approver encrypt a random challenge to the
candidate recipient key. Use a distinct pairing context bound to the
request and both key sets. The candidate signs a response for that
exchange only. Bind each signing key's proof to its role. Expose
only the specific pairing exchange to the applicant until approval. Do
not send revision keys before both devices authenticate the exchange.
Subsequent delivery needs no overlap between devices.

Bind service challenges to the purpose, session or reset transaction,
scope, generation, actor, target, request digest and expiry. Consume once
with the change. A repeated request can retrieve a scoped receipt after
authorization. It cannot authorize another action. Recheck session expiry,
membership, block and revocation on every request, including background jobs.

### Interrupted enrollment

The [browser checks](device-trust-experiment.md#what-was-verified) support
separating the following durable states. Store pending private material
inside the encrypted vault. Keep account sessions, the recovery secret
and document check answers out of it.

| Last local evidence | Safe continuation |
| --- | --- |
| Verified document and pending registration | Bind the registration to a commitment covering scope, initial keys, generation, signed root and encrypted package. Resume only the matching setup. A retry that supplies different keys fails even with a valid account login. |
| Verified comparison, approval pending | Retain the exchange, target, boundary, expiry and signed response. Check whether the signed change already committed. If the parent is still current, require fresh local authentication and a new session challenge for the unchanged, unexpired exchange. A changed target or expired uncommitted request needs a new comparison. |
| Commit outcome unknown | Match the signed change and its body digest to the saved attempt. Verify any successors before delivery. An unrelated branch or missing proof keeps access pending. Never grant twice to resolve uncertainty. |
| Approved, delivery pending | Retain the grant and encrypted delivery until receipt. Retry only after checking current membership and eligibility. Reject a changed binding. The recipient checks its own keys and the exact configuration before activation. |

Use separate, purpose-bound values for the displayed comparison and the
signed challenge answer. Bind both to the same exchange, including the
encrypted offer. Never accept a comparison supplied by the relay. The
user must have an independent way to inspect both ends.

## Concurrent device changes

The service serializes changes against the expected generation and exact
parent set. A client may still see incompatible signed successors of a
parent it already knows. A branch tip is the digest of the last verified
change on that branch. Keep enough signed ancestry to check late siblings.

1. **Verify before comparing.** Check scope, generation, parent digests,
   key roles and the signer's authority at those parents. Reject altered
   targets and out-of-scope evidence. An invalid or incomplete response
   stops dispatch without adding a revocation. Fetch missing parents.
2. **Separate intent from submission.** Sign the durable change including
   the operation, actor, target keys, rights, parents and any replacement
   generation. Bind the digest to a separate one-use service proof.
   Renewing the challenge leaves the change unchanged. Match the entire
   intent before treating a retry as a duplicate. Different bodies under
   one operation require review. A signature alone cannot establish
   service commit or authorize release of a key.
3. **Record evidence before sending.** Serialize verification with
   dispatch across tabs and workers for this scope. Persist the verified
   tips, revocations and restrictions together. Invalidate prepared
   deliveries, keep pending edits and their identities. On write failure
   stop sending and require revalidation. Reload this state after restart.
4. **Resolve explicitly.** Require evidence covering every known tip,
   retaining all revocations. Recheck authority, current service state and
   history boundaries before [retrying](#commits-and-retries). Re-encrypt
   pending edits for the resulting membership. A partial response, old
   receipt or timestamp cannot lift a restriction.

| Verified changes | Result and route back to sync |
| --- | --- |
| Independent revocations | Keep all removals. A surviving authorized peer can sign a common successor referencing all tips. With no survivor use [recovery after mutual revocation](decisions/008-device-identity-and-recovery.md#recovery-after-mutual-revocation). |
| Revocation and a grant by the removed signer | Suspend the grant, upgrades and dependent grants. Exclude them from the common successor. A surviving eligible authority must confirm any new grant against the reconciled state. |
| Competing recoveries | Neither branch supplies readers. Require a [confirmed recovery](#recovery-without-an-enrolled-client) covering all tips, with one fresh enrollment. Never reuse either proposed identity. |

Until resolution, enforce [restricted sync](decisions/007-device-revocation.md#conflicting-device-changes)
on uploads, retries, approvals and key deliveries. Keep local work,
evidence review and the separate resolution path available. The
[browser experiment](device-trust-experiment.md#signed-conflicts) tests
detection and suspension. The [B9 implementation](security-architecture.md#competing-device-changes)
checks common successors and confirmed recovery against the account
transaction and the evidence known on each browser.

## Delivery and provisional results

Treat capture readiness and completeness of the displayed day separately.

| Local evidence | Capture on the new device | Result after the self-check or skip |
| --- | --- | --- |
| No verified grant or matching configuration | Setup pending | No personal result |
| Valid grant and configuration, initial delivery unknown or incomplete | Save immediately within the grant | Provisional result from local evidence, including unknown |
| All known eligible changes for the day applied | Continue recording | Recomputed result with last sync status |

An eligible peer signs and encrypts a delivery summary for the specific
grant. Include the configuration reference, covered days, known eligible
revision and removal references, unresolved items and the peer's verified
sync position. A peer can attest only to days within its own access. Keep
dates and lists inside the encrypted summary. If it cannot classify a
missing reference, leave coverage pending. Never send excluded dates
or ask the service to decide which entries belong to a day.

Persist pending references and applied operations across restarts. Accept
summaries and key copies in either order. Combine known requirements.
A stale or shorter summary cannot clear a gap. Close it only on verified
application of the revision or a covering correction or removal. Ignore
duplicates. Discard a summary for a different grant. Recheck permissions
between batches. A new gap reopens provisional status. An empty relay page
cannot establish completeness. A verified summary describes what the peer
has seen and cannot rule out withheld or unsent changes.

For [D-039](../product/user-journeys.md#record-offline-during-a-time-zone-change),
commit the assigned day, zone version, operation and encrypted queue entry
in the same local transaction. Serialize capture with applying a zone
change. Keep the date shown to the user at capture even if the change
arrives during the save. An explicit date correction creates a separate
operation. Never recompute the date from the client's current zone on retry.

## Commits and retries

Before sending, retain the attempt digest with the encrypted local edit.
Use one [account-scoped transaction](decisions/002-server-database.md#decision-and-limits)
for each operation. Use a composite unique constraint on scope and
operation, independent of generation. Scope foreign keys and row policies
for revisions, copies, receipts, pairing, recovery and delivery state.

1. Authenticate and establish the internal account. Check the active
   generation, enrollment and permissions before any receipt lookup.
2. If the operation exists, return its opaque reference. Only return
   signed evidence already addressed to this enrollment. Never release
   an excluded replacement. Match the retained attempt digest or verify
   the decrypted intent locally. Preserve uncertain edits for review.
3. Otherwise compare the expected membership tips and parent with current
   state. Reject stale writes. Atomically store the record, initial key
   copies including recovery, receipt and delivery position. On a unique
   constraint race restart the authorized transaction.
4. On changed membership, refresh and revalidate locally before retrying.
   On a changed parent, resolve the correction or deletion first. Keep
   removal markers. A retry after a lost response must never undo an undo.

The service cannot verify encrypted dates or equal plaintext. Recipients
independently verify and deduplicate. A signed revision on its own cannot
prove that a hostile relay will retain it.

## Recovery without an enrolled client

Use an explicit recovery action. A timeout, empty device list or failed
sign-in cannot select D-041. Offer ordinary pairing if a trusted device
survives. Distinguish loss of trusted state from a [fresh start](decisions/008-device-identity-and-recovery.md#loss-of-all-trusted-device-state).

1. **Read recovery material.** After rate-limited account reauthentication,
   permit an account-scoped read of the encrypted package, public bindings
   and signed membership evidence only. No ordinary sync, approval,
   observation or device-based password reset is available through it.
2. **Prove recovery authority.** Open the package locally. Match the saved
   fingerprint, scope and recovery public keys. Validate available signed
   changes and revocations. Prove possession by signing a fresh challenge
   for a recovery read. Consume it once. Only then allow a scoped read of
   encrypted records and recovery copies into isolated storage. Show gaps.
3. **Prepare the transition.** Warn about the impact on other devices.
   Record explicit confirmation. Persist the fresh enrollment, transition
   identifier, previous tips and new random generation locally before
   submission. Sign the transition with recovery authority. Bind a
   separate one-time commit proof to its digest and target enrollment.
   The new full-history enrollment is the only initial member. An older
   grant cannot add even an unknown device to the new generation.
4. **Commit once.** Recheck the account proof, challenge, recovery signature,
   source generation and tips. In one transaction record the transition,
   close previous device permissions and invalidate their sync sessions,
   challenges and pairing requests. Preserve history, operation receipts
   and known revocations. Reject old-generation writes, device reset proofs
   and key distribution. A stale base requires reconciliation.
5. **Restore and resume.** Verify the committed transition and persist
   the new state before normal sync. Locally open each available recovery
   copy and protect the verified revision key for the new enrollment.
   Checkpoint completed batches. Discard transient recovery secrets on
   lock, exit or completion. Resuming unfinished batches requires renewed
   recovery proof and a current grant. Never reset membership to resume.
   Generate fresh revision keys for future writes. Re-enroll returning
   devices with new keys. Check [confirmed imports](decisions/007-device-revocation.md#recovering-pending-changes-from-a-revoked-device)
   against current grants, dates, parents and prior operations.

| Failure | Required behavior |
| --- | --- |
| Wrong proof, incomplete chain or interruption before commit | Keep existing history intact. No automatic fresh start. Defer activation until verification succeeds. |
| Lost commit response | Reauthenticate and query the saved transition identifier. Verify its digest and any later changes. Never replay a snapshot over subsequent approvals. |
| Two verified recoveries from one parent | Keep both as evidence and union known revocations. Pause uploads and grants in either delivery order. Resolve through another confirmed recovery naming both tips. Never union the two sets of readers. |
| Old device learns of the transition | Stop sends and preserve pending edits locally. A [withheld transition](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation) can leave a disconnected branch operating under old permissions. |

The recovery document remains an independent route to history. Exclusion
of old enrollment keys cannot protect against someone who also obtained
the recovery secret and matching encrypted material.
