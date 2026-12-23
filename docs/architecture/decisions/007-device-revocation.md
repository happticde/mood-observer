# ADR-007 · Device access and revocation

Accepted for [F-016 through F-018](../../product/feature-catalog.md#foundation-and-first-daily-use)
in v0.1.0. A device is an independently enrolled browser environment or
application for one account on one instance. Two browser profiles on the
same computer require separate approval. Tabs sharing an enrollment use
the same approval. Clearing the enrollment data requires a new enrollment.

Under [D-031](../../product/product-decisions.md#clarification-after-product-validation),
all authorized devices are peers for sync within their
[history grants](008-device-identity-and-recovery.md#history-access).
They can sync at different times through
the instance without a primary device or an independent confirmation service.
This replaces the earlier requirement to establish global key freshness
before every upload. The [comparison](../key-state-options.md) records why.

## Who can change device access?

| Action | Required authority |
| --- | --- |
| List the account's devices | Sign in to that account. |
| Temporarily block server access, including from a limited device targeting a full-history device | Reauthenticate to the account. Apply the extra check below if this is the last device in either protected group. |
| Block the last unblocked authorized device or the last unblocked full-history device | Reauthenticate to the account and either authenticate locally again on the target device or prove possession of the content recovery key locally. |
| Lift a server block | Reauthenticate to the account. Also obtain approval from another authorized, unblocked device or prove possession of the content recovery key locally. |
| Permanently revoke another limited device | Have account access and either authenticate locally again on an authorized device or use the content recovery key locally. |
| Permanently revoke another full-history device | Have account access and either authenticate locally again on another authorized full-history device or use the content recovery key locally. |
| Approve an additional device | Sign in and obtain approval from an authorized device or use the content recovery key locally. Follow the [separate history grant](008-device-identity-and-recovery.md#history-access). |

Offer these controls immediately after [account recovery](006-local-account-recovery.md#after-a-password-reset).
A server block stops the enrollment from syncing or resetting the password
through the service. It leaves the content keys unchanged. Someone with
only the account recovery code could disrupt access but cannot authorize a
new reader or permanently remove an existing reader from the encrypted data.

Check both last-device rules for the same account and instance as part of
the block operation. A limited device never counts as a remaining device
with full history. Concurrent requests must not bypass either rule. An offline
device can still be authorized. The service cannot tell whether its owner
still has it. A user who loses their only device and recovery document
cannot fully block that device with the account password alone.

A blocked enrollment cannot approve its own return. If all devices are
blocked, lifting the first block requires account reauthentication and
the content recovery key. A permanent revocation cannot be reversed.
Using that device again requires a new enrollment.

## Removing the current device

Users can retire the device they are using, for example before selling a
phone. Require fresh account and local authentication. Show pending edits
and require explicit confirmation before discarding any unsynced work.
For the last authorized device or the last device with full history, also
warn about loss of access and verify the user's saved content recovery key
locally. A remaining limited device does not remove this requirement.

After revocation and sign-out succeed, remove the enrollment's local keys,
encrypted records and queue. Preserve other accounts on the same client.
Do not promise physical erasure of every copy. This deliberate removal
differs from [remote revocation](#recovering-pending-changes-from-a-revoked-device),
which retains pending edits on the missing device.

## What revocation protects

Full revocation blocks server access and rotates the key for future
content. Exclude the revoked enrollment from the new key even if the
[sync operator](../overview.md#who-can-read-the-content) hands it the
encrypted updates. A change to a server record alone cannot achieve this.
Keep existing history encrypted under its previous keys. Revocation cannot
take back keys or copies already held by the device.

Under [D-030](../../product/product-decisions.md#clarification-after-product-validation),
an enrolled device can unlock and work locally without a time limit or a
periodic server check. This assumes its protected local data remains
available. A disconnected device may continue to use local records after
revocation because it has yet to learn of the change.

## Reconnecting after a key change

Protection takes effect on each remaining device when it applies the
verified key change. Show when revocation started and which devices have
confirmed the change. A device that has yet to confirm stays pending.

For example, a laptop revokes a phone and immediately uses the new key.
A tablet that was offline throughout the change can keep recording.

1. Before upload, verify the enrollment's authorization and check available
   updates against the device's last verified state for this account and
   instance. A consistent, unchanged state permits sync without another
   device online. A server assertion alone cannot authorize a change.
2. Retain verified revocations across restarts. Never revert to an older
   state or silently undo a revocation. If authorization or the presented
   state fails validation, retain the encrypted queue and pause uploads,
   including background retries. Local recording remains available.
3. After applying a change, re-encrypt all pending edits locally for the
   latest verified state before transmission, preserving each record's
   [history boundary](008-device-identity-and-recovery.md#history-access).
   Preserve operation identities
   and recheck retries so no queued copy goes out under a superseded key.

## Accepted risk of a withheld revocation

A malicious sync operator can hide the laptop's revocation from the tablet
and keep presenting the same authentic state the tablet already trusts.
The tablet may then upload new observations and corrections under the old
key. If the operator gives those encrypted changes to the revoked phone,
whoever can use its old key can read them. The operator alone gains no
decryption key. [RFC 9420, section 16.9](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.9)
describes the underlying delivery risk.

This exposure can last indefinitely for a device kept unaware of the change.
Once the tablet applies the revocation, further uploads from it use the new
key. This cannot recall old ciphertext already shared. The device list must
distinguish confirmed devices from those still pending. Missing confirmation
alone does not establish whether a device is offline or an update was hidden.

## Conflicting device changes

Apply [D-032](../../product/product-decisions.md#clarification-after-product-validation)
to verified changes for the same account and instance. Preserve every
valid revocation, including independent concurrent revocations. Neither
delivery order nor a later timestamp can restore access.

For example, a laptop revokes a phone while the phone approves a tablet
from the same starting state. On discovering both changes, keep the phone
revoked and suspend the tablet's approval. Require fresh confirmation from
a still-authorized device before including the tablet in future key
distribution. If either device already received a key, removing its
approval cannot take that key back. Apply the [rotation rule](#what-revocation-protects)
before resuming uploads.

If a client cannot establish a consistent authorized state, enter restricted
sync for that account. For example, two devices might revoke each other.
Preserve both revocations and never select a winner by timestamp.
If neither has a surviving peer, use [content recovery with a fresh identity](008-device-identity-and-recovery.md#recovery-after-mutual-revocation).

| Available while restricted | Paused while restricted |
| --- | --- |
| Local recording and corrections after unlock, local history and analysis, security review and conflict resolution | Uploading personal changes, including background retries, and approving new devices |

Keep pending edits encrypted across restarts. Explain what is paused and
how to review the conflict. Resume only after the client verifies a
resolution that preserves known revocations and passes the
[normal upload checks](#reconnecting-after-a-key-change). A conflict cannot
grant rights to a blocked or revoked enrollment.

## Personal security log

Under [D-033](../../product/product-decisions.md#clarification-after-product-validation),
each user can review their own device approvals, blocks, unblocks and
revocations, password changes and resets, account and content recovery,
changes to recovery secrets and detected security conflicts. Show an
in-app notice for particularly important changes on every reachable
authorized device for that account. Keep security review available in
restricted sync.

Exclude observations, indicator names, signals, passwords, tokens, codes,
keys and recovery documents from entries and notices. See
[OWASP guidance on log exclusions](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude).
The [operator can suppress delivery](#accepted-risk-of-a-withheld-revocation).
An empty log cannot establish that no change occurred.

## Recovering pending changes from a revoked device

Keep pending changes encrypted locally and block all sync under the revoked
enrollment. If the device is found, require fresh enrollment for the same
account and explicit confirmation before importing pending changes. Apply
the latest verified key and preserve original operation identities. A retry or a
lost acknowledgment must never create a duplicate or restore an undone event.

## Planned verification

| Scenario | Expected result |
| --- | --- |
| Enroll two profiles for A and one for B on the same laptop. | A can manage its profiles individually. A cannot list, block, revoke or approve devices for B. |
| Recover only the account and reauthenticate. | Blocking a non-final device is possible. Blocking the last device, approving a reader and permanent revocation require additional proof. |
| Attempt to block the last two devices concurrently with account credentials alone. | At least one stays unblocked. Another account's devices cannot satisfy the check. Test each additional proof separately. |
| Keep a limited phone active while blocking the last two full-history devices concurrently. | Account reauthentication alone cannot block both. The phone cannot permanently revoke either with its own local proof. |
| Retire the only full-history laptop while a limited phone remains. | Warn and verify the content recovery key before removing the laptop. The phone gains no additional rights. |
| Block a phone with queued edits and retry in the background. | The service rejects reads, writes and device-based password resets for that enrollment. |
| Try to lift a block with the blocked phone itself, an unrelated account's device or account credentials alone. | All fail. With fresh account authentication, a different unblocked authorized device can approve. If all are blocked, require the content recovery key. |
| Retire the last authorized device with a pending edit. | Missing local or account authentication, an incorrect recovery key or declining data loss prevents removal. After success, only this enrollment's local data and keys are removed. |
| Revoke the phone and give it ciphertext produced with the new key. | Remaining authorized devices with the new key can read the synthetic observation. The revoked phone cannot. |
| Restart an enrolled browser offline long after its server session expires. | Local unlock, recording and corrections still work. No remote wipe is promised. |
| Withhold the rotation and present the tablet's unchanged verified state. | Demonstrate that the phone with the old key can read a synthetic update sent in this window. The tablet remains unconfirmed on the laptop. |
| Deliver the rotation, restart the tablet and replay the previous state during a background retry. | The tablet rejects rollback. Pending edits stay local until validation succeeds, then leave only under the replacement key. |
| Enroll a recovered phone again with a pending edit and an event whose acknowledgment was lost. | No automatic import. Confirmed import adds only the missing edit, even after a retry. |
| Deliver the phone revocation and tablet approval in either order, then replay the approval. | The phone stays revoked and the tablet needs fresh approval. Independent revocations survive. |
| Detect an unresolved conflict for A, restart and retry a queued upload. | Local work and security review remain available. No uploads or approvals for A until verified resolution. B is unaffected. |
| Trigger a critical security change for A with two reachable authorized clients and an unrelated account B. | Both A clients show a notice. B cannot read A's log or receive its notices. Check entries and notices for synthetic observations and secrets. |

## Open decisions

Specify the protocol for concurrent changes, enrollment after local state
loss, device confirmation, local key protection and interrupted removal.
Define which security events trigger notices, how to verify their origin,
how long to retain them and what to show after delayed delivery.
