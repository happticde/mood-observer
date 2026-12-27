# v0.1.0 implementation plan

**Implementation scope.** Start with [one account isolation test](#a1).
Verify the technical foundation for a private space across devices using
local services, disposable profiles and synthetic data. The first integrated
version for [internal testing](../product/roadmap.md) targets v0.2.0.
The [accepted decisions](overview.md#client-strategy)
govern. The [security design](security-architecture.md) and
[protocol](security-protocol.md) remain proposals.

## How to use the plan

Apply the AI Development Lifecycle (AIDLC) incrementally under
[D-001](../product/product-decisions.md). Follow the [project workflow](../../AGENTS.md#standard-aidlc-workflow)
for one package at a time. Before implementation, define a repeatable
[end-to-end check](../agents/dev-env.md#end-to-end-examples) for the user
outcome. Check affected journeys during implementation and independent
code review. If a defect escaped an earlier check, identify the missing
assertion or sequence and add it to the regression tests. Use what the
check revealed to refine the next related package.

Use the [task form](../../.github/ISSUE_TEMPLATE/task.yml) for delivery.
Each entry gives a goal, scope, prerequisites, source and acceptance test.
Use the [feature catalog](../product/feature-catalog.md#foundation-and-first-daily-use)
as the parent scope. Link each task
to the [Mood Observer project](https://github.com/orgs/happticde/projects/3),
its parent if present, the native v0.1.0 milestone and its
[final acceptance issue](#final-acceptance).
Keep status and work order on the board. Record the reviewed revision,
commands, results, skipped checks and remaining blockers in the issue.

Extend account isolation checks whenever a package adds a table, endpoint,
queue or worker. Repeat with a different instance, account and history.
Reject foreign reads, writes and deliveries even after a retry. Keep
evidence free of secrets. No package includes deployment or publication.

## F-016 · Private local accounts

### A1

**Isolate the first account-owned row.** Start from
[ADR-002](decisions/002-server-database.md#acceptance-evidence-for-v010)
and [ADR-003](decisions/003-backend-framework.md). No predecessor.
Use a minimal ASP.NET Core integration test, the first PostgreSQL migration
and separate migration and runtime roles. Supply authenticated test
principals inside the test host. Keep sign-in and sync routes out of scope.

- [ ] With the real runtime role and a pool of one, use A, B, no account,
  then A. Omit the query filter. Each principal sees only its own row.
  Missing context exposes nothing.
- [ ] Reject foreign inserts and ownership changes. Foreign updates and
  deletes affect zero rows. Repeat after rollback and worker retry.
  Inspect stored rows and returned results separately.

### A2

**Register by invitation.** After [A1](#a1), implement the
[console policy and redemption transaction](decisions/005-instance-registration.md)
with [local Identity accounts](decisions/004-account-sign-in.md).

- [ ] Race two redemptions. Exactly one ordinary account is created, even
  for the first invitation. Reject duplicate usernames, expired codes at
  48 hours and direct requests without a valid code.
- [ ] Close and reopen registration. Prior codes remain invalid even after
  deleting the last account. Inspect logs and storage for the test code.

### A3

**Connect an authenticated browser.** After [A2](#a2), review the
[client origin and session proposal](security-architecture.md#account-and-local-unlock).
Bind requests to the authenticated internal account. Exclude external sign-in.

- [ ] From a separate static client origin, sign in without email or
  third-party cookies. Reject an untrusted origin, redirects and a forged
  account identifier. Verify expiry, logout and service restart.
- [ ] Repeat A1 through authenticated requests. Inspect browser storage
  and diagnostics for passwords and session handles. Login grants no
  content or device approval.

## F-017 · Encrypted content and recovery

### B1

**Review the protection boundary.** After [A3](#a3), review the
[threat model](security-architecture.md#trust-and-deployment) and
[encoding and key roles](security-protocol.md#encoding-and-key-roles).
Record engineering decisions or blockers before adopting any profile.

- [ ] Trace what a publisher, relay, administrator, limited device and
  stolen backup can read. Inspect synthetic traffic and agree on exposed
  metadata, trusted updates and secret exclusions.
- [ ] Compare maintained implementations with published vectors and
  [interoperability evidence](security-experiment.md). Reject altered
  bindings and malformed inputs. Measure local unlock cost on desktop
  and Android. Keep fixture encoders and test secrets out of the product.

### B2

**Activate one protected enrollment.** After [B1](#b1), bind the
[first device](decisions/008-device-identity-and-recovery.md) to registration,
its encrypted vault and the [document](decisions/006-local-account-recovery.md#one-recovery-document).

- [ ] Restart before and after commit. Resume only the same setup. Missing
  either local answer prevents every personal save, including offline.
  Only the verified first enrollment gets full history.
- [ ] Inspect browser and server storage. The account password cannot
  unlock the vault. Clearing site data cannot repeat initial setup.

### B3

**Store one encrypted revision.** After [B2](#b2), implement the
[record, device copy and recovery copy](security-architecture.md#revision-keys-and-delivery)
and [atomic receipt](security-protocol.md#commits-and-retries) for one writer.

- [ ] Open the same synthetic record via each intended path. Reject
  tampered headers and foreign copies. The client must flag a different
  decrypted intent under the same identifier. Inspect the database, logs
  and restored backup for plaintext.
- [ ] Lose a reply and retry. Observe one stored operation. An identical
  identifier in B cannot retrieve A's receipt or ciphertext.

### B4

**Pair a limited second browser.** After [B3](#b3), implement
[interrupted enrollment](security-protocol.md#interrupted-enrollment)
and [history access](decisions/008-device-identity-and-recovery.md#history-access).

- [ ] Substitute a request, expire an interrupted comparison and retry
  delivery after restart. Activate only with the verified configuration.
- [ ] Give the recipient all ciphertext. It can read the approval morning
  and cannot decrypt yesterday. Only an authorized full peer or verified
  recovery can grant a separate upgrade.

### B5

**Control service access.** After [B4](#b4), apply the
[block and unblock rules](decisions/007-device-revocation.md#who-can-change-device-access).

- [ ] Race the last two blocks with and without a limited peer. Preserve
  both protected groups unless the additional proof succeeds.
- [ ] Deny blocked reads, writes, reset proofs and approvals. Test all
  devices blocked. The target cannot approve its own return.

### B6

**Recover account access.** After [B5](#b5), exercise
[both reset paths](decisions/006-local-account-recovery.md#forgotten-passwords).

- [ ] Race code redemption and interrupt replacement. Verify single use
  and safe replacement. Test fresh local proof on an authorized device
  and reject blocked or stale proofs.
- [ ] Both paths expire A's sessions, preserve local data and leave B
  unaffected. Require a new login and device check before sync.

### B7

**Revoke and rotate.** After [B5](#b5), implement
[revocation and confirmation](decisions/007-device-revocation.md#reconnecting-after-a-key-change).

- [ ] Withhold a revocation and demonstrate the exposure. Apply it, restart
  and replay the old state. A pending retry retains its operation and uses
  fresh encryption. Give the removed device every new copy. None opens.
- [ ] Show pending and confirmed devices. Interrupt voluntary removal.
  Verify last-device proof, explicit loss confirmation and scoped cleanup.
  Remote revocation preserves queued edits and prevents device resets.

### B8

**Recover content or start over.** After [B6](#b6) and [B7](#b7), exercise
[loss of trusted state](../product/user-journeys.md#recover-after-losing-all-trusted-device-state)
and [loss of every recovery path](../product/user-journeys.md#move-to-a-new-phone).

- [ ] With a stale archive, confirm recovery, lose the reply and resume
  batches. One fresh reader remains. Reject old grants and sessions.
  Show gaps and preserve known revocations.
- [ ] Wrong proof or cancellation leaves history intact. Only separate
  confirmation creates a new history and document. No old edit crosses over.

### B9

**Resolve competing changes.** After [B8](#b8), take the
[signed conflict cases](device-trust-experiment.md#signed-conflicts) through
[verified resolution](security-protocol.md#concurrent-device-changes).

- [ ] Deliver siblings in both orders, including dependent grants and
  mutual revocation. Restart, retry from another tab and run a worker.
  A retains local editing and conflict review. No upload, approval or
  key delivery escapes. B continues syncing.
- [ ] Reject a resolution omitting a tip or revocation. Verify a surviving
  peer's common successor or a fresh recovery covering both recoveries.
  Recheck queued operations and recipients before the first resumed send.

## F-018 · Offline capture and sync

### C1

**Save and reopen offline.** After [B9](#b9), exercise the
[static application and encrypted queue](overview.md#what-must-work-when-the-server-is-unavailable)
in an ordinary desktop tab and on Android.

- [ ] Disconnect both servers. Record, close, restart offline, unlock
  and undo. Abort a save and simulate quota failure. Confirm only durable
  writes. Explain refused persistence and possible loss after eviction.
- [ ] Lock or switch accounts mid-write. Check other tabs, cached files
  and retry state for stale access. No worker can unlock the vault.

### C2

**Converge without overlapping sessions.** After [C1](#c1), run
[alternating sync](overview.md#one-offline-break-two-devices) and
[confirmed import](../product/user-journeys.md#find-a-revoked-phone).

- [ ] Reconnect twice, drop an acknowledgment and open the peer later.
  Reverse direction with background sync disabled. Each deliberate tap
  counts once and replay never restores an undone event.
- [ ] Re-enroll a revoked phone. Declining import transfers nothing.
  Confirming twice adds only missing, still-authorized edits.

### C3

**Preserve calendar and delivery boundaries.** After [C2](#c2), run
[date corrections](security-architecture.md#calendar-and-write-authority)
and [incomplete delivery](security-protocol.md#delivery-and-provisional-results)
with synthetic data. Daily scoring belongs to v0.2.0.

- [ ] Change zone offline. Retry across rotation and retain the assigned
  day. Move an event across the grant boundary in both directions. Reject
  a stale edit and verify removal without exposing the hidden date.
- [ ] Interrupt a large transfer during rotation. Resume with another
  eligible peer. Record after configuration arrives. Keep gaps provisional
  through duplicate and reordered batches. Measure time and bytes to first use.

## Release prerequisites

Before scheduling a full run, check the [milestone](https://github.com/happticde/mood-observer/milestone/1)
and [acceptance issue](https://github.com/happticde/mood-observer/issues/2).
Verify that all required changes have merged and related fixes have passed
their combined checks. Resolve known release-blocking defects before the run.
Confirm that the [local fixtures](../agents/dev-env.md#choosing-checks)
can exercise both [signed archive scopes](../agents/dev-env.md#signed-user-archives).
Check access to disposable desktop profiles and an authorized
[physical Android test device](../agents/dev-env.md#supplemental-delivery-and-android-roles).

v0.1.0 requires no test deployment, installation guide or independent
security assessment. Keep the [remaining security questions](security-architecture.md#evidence-still-required)
visible for later review before personal use.

If a prerequisite is missing, keep the release on hold. Record the
blocker and next action in the acceptance issue. Continue [focused checks](../agents/dev-env.md#choosing-checks)
on the affected work. An explicitly requested rehearsal can run while
blocked. Label its results as partial evidence. A merge alone does not
select a release candidate.

## Final acceptance

Once the [prerequisites](#release-prerequisites) are met, identify one
merged release candidate in the acceptance issue. Review the entire
change set since the previous publication. Run A1 through C3 and all
follow-up regressions on that candidate. Record results as they arrive,
including failures, skipped checks and reasons. Measure
[elapsed time including Android](../agents/dev-env.md#accepting-enrollment-results).
Report which components were simulated. This evidence covers local
behavior with synthetic data only.

For local enrollment, accept a clean first pass or a complete
[matrix after targeted retry](../agents/dev-env.md#accepting-enrollment-results)
on unchanged inputs. Require all 16 groups and 176 results in one run.
Record retries and the first failure separately from functional coverage.
Investigate shared or repeated failures. A partial rerun cannot close
the gate. If the candidate changes, retain the previous report as history
and repeat full acceptance on the next candidate before recommending
release. Never combine evidence across commits.

- [ ] Repeat [isolation after migration and restore](decisions/002-server-database.md#acceptance-evidence-for-v010)
  on the complete schema with pooled requests, retries and workers.
- [ ] Restore a [signed user archive](security-architecture.md#recovery-and-continuity)
  in isolation. Detect missing records and revalidate grants and removals.
  Verify that a restricted export excludes hidden history and full recovery material.
- [ ] Review the [protection boundary](#b1), protocol assumptions,
  recovery, metadata and diagnostics using the local fixtures. Verify loss,
  conflict resolution, key rotation and confirmed fresh start. Record
  limits on deletion, retention and migration.
- [ ] Run the [foundation checks](overview.md#evidence-required-before-daily-use).
  Record desktop and physical Android results separately for
  [unlock](../agents/dev-env.md#local-unlock) and
  [offline restart](../agents/dev-env.md#offline-recording-and-restart).
  Exercise authenticated sync separately, including
  [supplemental delivery and both Android roles](../agents/dev-env.md#supplemental-delivery-and-android-roles).
- [ ] Identify the exact candidate, merged changes, skipped checks and blockers.
  Release and publication remain with the owner.

Keep external sign-in (F-022) and the full personal security log and
notices (F-023) unscheduled. B9 includes the local conflict information
needed to recover. Revisit the two [first-use journeys](../product/product-spec.md#first-daily-use)
and capture timing for v0.2.0 before daily use.
