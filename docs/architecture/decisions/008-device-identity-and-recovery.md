# ADR-008 · Device identity and content recovery

Accepted for [F-017](../../product/feature-catalog.md#foundation-and-first-daily-use).
Each enrollment generates independent cryptographic identity keys for its
account and instance. The account password authenticates the user to the
service. It plays no part in generating, protecting or unlocking content
keys. Changing it leaves encrypted records and device identities intact.

## Device identity and permissions

An enrollment identifies a particular [browser environment or application](007-device-revocation.md).
Verify what that identity may do separately. Possessing its identity keys
alone grants no content access. A user can enroll another browser on the
same computer without copying the first browser's identity. Neither browser
is a primary device.

## History access

Under [D-034 through D-038](../../product/product-decisions.md#clarification-after-product-validation),
the first enrollment for a new account automatically receives full
history access after setup and the [local recovery document check](006-local-account-recovery.md#one-recovery-document).
This grants no administrative rights. An empty device list after loss
or revocation cannot repeat initial setup for an existing history.

Ordinary approval of an additional device grants limited history access.
Fix the boundary at the start of its authorization day in the
[user's time zone](../../product/domain-model.md#calendar-days-and-corrections).
It stays fixed across later time zone changes. Use the observation's day, so
an earlier entry uploaded late stays outside the grant. An entry from
the morning of the authorization day is in scope even if approval took
place at noon.

Both access levels include the full current configuration, including
active indicators, scoring rules, available recommendations and shared
settings. Explain this exposure during approval. Earlier configuration
versions follow the history boundary. Preserve the meaning of observations
inside the grant even when an indicator changed earlier that day.

Under [D-040](../../product/product-decisions.md#clarification-after-product-validation),
approval and delivery may finish at different times. With verified current
configuration the user can record while the [result is provisional](../../product/domain-model.md#daily-signal).
An authorized device with access to the revision or the user's recovery
path can supply a missing key within the grant, even if the writer is offline.

An enrolled device can request full history. A still-authorized device
with full history for the same account and instance can approve the
request for that specific enrollment. Alternatively, the user can
reauthenticate and use the matching content recovery key locally, even
if no full-history device survives. A request alone changes no permissions.
Apply [device conflict rules](007-device-revocation.md#conflicting-device-changes)
to grants. A revoked identity must enroll again.

Enforce the boundary in the distribution of decryption keys. A limited
device must remain unable to decrypt excluded history even if the server
delivers every encrypted record. This also applies to backups, corrections
and re-encryption of queued changes after rotation. The
[distinction between joining and restoring history](https://www.rfc-editor.org/rfc/rfc9750.html#section-6.7)
also appears in RFC 9750. The comparison does not select a protocol.

## Date corrections

Under [D-039](../../product/product-decisions.md#clarification-after-product-validation),
retain the assigned day through a [zone change while offline](../../product/user-journeys.md#record-offline-during-a-time-zone-change),
including when re-encrypting queued changes. Use the verified new zone
for subsequent captures. An offered correction follows the rules below.

Check the effective observation date when creating or deleting an entry.
For updates, require access to both the original and proposed dates.
Enforce these rules on local actions, imported edits, sync and retries.
A limited device cannot backdate an entry before its grant, move an
inaccessible entry into scope or move a visible entry out of scope.

Consider a phone authorized on Tuesday and a laptop with full history.

| Laptop action | Result on the phone after sync |
| --- | --- |
| Move Monday's entry to Tuesday. | The corrected entry is visible. Its Monday version and previous edit history stay protected. |
| Move Tuesday's entry back to Monday. | Remove it from the phone's active view and daily signal. Do not disclose the revised Monday content. Previously disclosed copies cannot be recalled. |

Neither the upload time nor a later edit to an old entry changes its
access boundary by itself. A stale queued write cannot override a date
correction that has moved the entry outside the writer's grant.

## Recovery after mutual revocation

If the last two devices revoke each other, keep both revocations. Ordinary
device approvals stay paused under [restricted sync](007-device-revocation.md#conflicting-device-changes).
The user can resolve the conflict through a separate recovery path.

1. Reauthenticate to the account. If necessary, first recover account
   access using the [account recovery code](006-local-account-recovery.md#one-recovery-document).
2. Verify the user's content recovery key locally. Keep it off the server.
3. Enroll a fresh device identity and rotate the key for future content.
   Preserve all existing revocations. Never re-enable an old identity or
   distribute the replacement key to it.
4. Resume sync after verifying the recovered state. Pending changes on a
   revoked device still require [explicit import](007-device-revocation.md#recovering-pending-changes-from-a-revoked-device).

Without a remaining authorized device or a usable content recovery key,
there is no operator override. Explain the loss of recovery access before
offering a [separately confirmed fresh start](../../product/user-journeys.md#move-to-a-new-phone).
Failed recovery must never erase existing records.

## Loss of all trusted device state

Under [D-041](../../product/product-decisions.md#clarification-after-product-validation),
the user can [recover available history](../../product/user-journeys.md#recover-after-losing-all-trusted-device-state)
after reauthentication and local verification of their content recovery key.
Even an authentic old device list may omit a revocation. Initially give
only the fresh enrollment access to new writes in the recovered history.
Require new enrollment and approval for each returning device. Keep known
revocations. Previously disclosed copies and devices kept unaware of the
change remain subject to [ADR-007](007-device-revocation.md#accepted-risk-of-a-withheld-revocation).

An unresponsive peer or empty server list cannot establish loss. A password
reset, ordinary enrollment or full-history upgrade with trusted state leaves
other valid enrollments in place. A fresh start creates a separate history.

## Planned verification

| Synthetic scenario | Expected result |
| --- | --- |
| Enroll two browser profiles for one account, then reset the password. | Their identity keys are distinct. Neither identity nor content keys change with the password. |
| Present account credentials or an unapproved identity alone. | No content keys are released. |
| Complete initial setup, then lose all enrollments and sign in again. | Only initial setup with recovery verification grants automatic full access. A replacement needs the existing recovery path. |
| Authorize two devices in different local zones at the same instant, then change the user's zone. | Both receive the same first accessible day. Their grants and previously assigned observation days remain fixed. |
| Exercise both date moves above. Retry a queued edit from the phone after the second move. | Both moves require access to both days. No stale edit restores the entry or leaks its new contents. |
| Approve a phone at noon. Sync yesterday's entry late and today's red entry after a green break. | Yesterday remains inaccessible. The full current configuration is available. The [daily signal](../../product/user-journeys.md#request-access-to-earlier-observations) moves from provisional green to red. Tomorrow the phone still has access to its first day. |
| Record offline during a zone change, rotate keys and retry. | The original day and operation survive. Only a permitted correction can move the entry. |
| Recover after total loss using an authentic but stale list. | Only the fresh enrollment can read new writes. Replaying a former grant has no effect. |
| Deliver excluded ciphertext and an older correction after a key rotation. | Neither reveals protected history to the limited device. |
| Request full history and try approval by a limited, revoked or unrelated device. | All fail. Approval by a full-history peer applies only to the requesting enrollment. |
| Lose every full-history device but retain a limited one. | Reauthentication and local use of the matching content recovery key restore full access. The account reset code alone cannot. |
| Revoke the last two devices concurrently. Try account recovery alone, a key from another account and a valid recovery. | Only reauthentication and the matching content recovery key together allow a fresh enrollment. Old identities remain revoked and cannot read newly encrypted content. |
| Interrupt recovery before a new state is verified. | No ordinary approval, upload, automatic import or destructive fresh start occurs. |

## Open decisions

The [security proposal](../security-architecture.md) and [prototype protocol](../security-protocol.md)
describe how to apply these rules. The [key distribution method](../content-key-options.md),
local protections, protocol and libraries still need engineering verification.
