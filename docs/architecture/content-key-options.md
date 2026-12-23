# Content key options for asynchronous devices

Proposal for [ADR-008](decisions/008-device-identity-and-recovery.md#history-access).
Compare who can open each revision, including corrections to old dates.
The [history boundary](../product/domain-model.md#calendar-days-and-corrections)
and [revocation state](decisions/007-device-revocation.md#what-revocation-protects)
are independent. A device may have access to Tuesday but lose access to
new versions written after its revocation on Tuesday afternoon.

## Options

| Candidate | History grant | Revocation and offline edits | Cost |
| --- | --- | --- | --- |
| One shared content key for all history | Giving a new device that key exposes earlier records. | Rotation protects later writes only once applied. | Fails the history boundary. |
| Independent key per revision, protected separately for each eligible device | Grant access to eligible revisions only. An authorized device must make earlier keys available on a later grant. | Each writer can prepare changes independently. Recheck recipients and re-encrypt pending changes after rotation. | More protected key copies as devices and revisions grow. |
| Independent key per revision, grouped under keys for an observation day and device membership state | A whole group can be granted only if every revision in it has the same eligible readers. | Split groups on revocation, including within a day. Concurrent offline writers may create separate groups for the same day. | Fewer device-specific key copies for many edits, more state to reconcile. |

Both viable candidates use [envelope encryption](https://docs.cloud.google.com/kms/docs/envelope-encryption).
A content key encrypts one revision. The application protects that key
separately for the intended readers. All operations on usable content
keys stay on trusted clients. The reference explains the concept. No
cloud key service is proposed.

For 20 revisions on one day and three eligible devices, direct distribution
requires 60 device-specific key copies. With one group, the third option
needs 20 protected revision keys plus three protected copies of the group
key. This counts operations on keys, excluding recovery, signatures and
metadata. It does not measure storage or latency.

## Recommendation for a prototype

Start with direct distribution per revision. It lets us test the permission
rules without coordinating a group key between offline writers. Measure
recovery and full-history grants with a long synthetic history before
deciding whether grouping pays off. No protocol or library is selected.

Test both candidates against the same cases.

- A new phone needs the current configuration and today's morning entries
  even when their writer is offline. Identify who can grant each missing
  key. Never give the phone a key that unlocks excluded configuration history.
- Move an entry from Monday to Tuesday and back. A Tuesday device sees
  only the eligible revision. It can remove the item from its view without
  learning the protected replacement. A stale write must not restore it.
- Revoke a device at noon. Correct a morning entry after rotation. The
  revoked device cannot decrypt the correction with its retained keys.
  Preserve the [known limit on hidden changes](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation).
- Restore with user-held recovery material after losing every device.
  Test how post-rotation content stays recoverable without making a
  limited device capable of recovering history on its own.
- Verify the writer's permission independently of who can read a revision.
  Record what timestamps, recipient lists and record relationships the
  server can infer before choosing a storage format.
