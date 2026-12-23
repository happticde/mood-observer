# ADR-006 · Local sign-in and account recovery

Accepted for [F-016 and F-017](../../product/feature-catalog.md#foundation-and-first-daily-use)
in v0.1.0. Users choose a username unique within their instance and a
password. Local accounts have no email address or display name in this
release. Use the stable internal account identifier from
[ADR-004](004-account-sign-in.md) for ownership and recovery.
Keep the password independent of [device identities and content encryption](008-device-identity-and-recovery.md).

## Forgotten passwords

Users can reset a forgotten password in either of two ways.

- **Account recovery code.** A successful reset consumes the code and
  issues a replacement. Only one request can succeed for a given code.
  See [NIST SP 800-63B, section 4.2.1.1](https://pages.nist.gov/800-63-4/sp800-63b/events/).
- **Previously authorized device.** Require fresh local user authentication
  for this reset and cryptographic proof from a device still authorized for
  this account. The user needs neither the old password nor the document.
  An unlocked app, an active session or a device identifier alone cannot
  authorize a reset.

There is no administrative password reset, including through the console.
This keeps account recovery under user control without requiring email.
An operator with direct access to the server could still change account
records. The [content protection boundary](../overview.md#who-can-read-the-content)
must hold even then.

## After a password reset

Both paths invalidate all existing server sessions and sign-in tokens for
the account, including those on the device used for recovery. Offer a
direct path to [review, block or revoke devices](007-device-revocation.md#who-can-change-device-access).
A reset on its own preserves device approvals, content encryption, local
encrypted records and pending changes. Resume sync only after a new sign-in
to the same account and a successful device authorization check.

Blocking or revoking a device stops further sync and device-based resets at the service.
It cannot remotely erase copies on a disconnected device. The
[offline workflow](../overview.md#what-must-work-when-the-server-is-unavailable)
must remain independent of the lifetime of a server session.

## One recovery document

Give the user one document with two independent secrets. The user can
save them together, but theft of the document puts both at risk.

| Secret | Purpose | Boundary |
| --- | --- | --- |
| Account recovery code | Reset the local password. | Grants no device approval or access to existing content. |
| Content recovery key | Recover encrypted content on the user's device. | Cannot reset the password. Never send this key or the complete document to the server. |

Before the first personal observation, ask the user to enter selected
parts of both secrets from the saved document. Verify them entirely on
the client. Apply [D-029](../../product/product-decisions.md#clarification-after-product-validation)
to every recording path, including offline saves. This checks that the
user can consult the document at setup time. It cannot guarantee that
they will keep it safe.

After code redemption, explain that the previous document's account code
is spent and its content key remains valid. Producing an updated document
requires both secrets to be available locally. Warn the user to keep the
old document until the content key is safely backed up.

If both account recovery paths are lost, the user cannot reset a forgotten
password. Losing access to content is a separate outcome. Follow the
[new phone journey](../../product/user-journeys.md#move-to-a-new-phone)
for a separately confirmed fresh start. A failed reset must never erase data.

## Planned verification

| Scenario | Expected result |
| --- | --- |
| Register and sign in without a mail service. | A unique username and password suffice. A duplicate username cannot take over an existing account. |
| Skip the document check or enter incorrect parts of either secret, then try to record online and offline. | No personal observation is saved or queued. After both checks pass, routine recording requires no further document check. |
| Redeem the same code concurrently on new browsers and replay it. | Only one reset succeeds. A replacement code is issued. The content key is unchanged and existing observations stay locked. |
| Reset from an authorized device without the document. | Fresh local authentication and valid device proof succeed together. A session alone, stale proof, a revoked device or another account's device fails. |
| Reset account A by each route while A and B have active sessions and queued edits. | All previous sessions and tokens for A fail. B is unaffected. A's encrypted edits sync only after A signs in again on a still-authorized device. |
| Revoke an offline phone during recovery, then reconnect it. | The service rejects sync, queued writes and password resets from that enrollment. |
| Try an invitation, another account's code or an administrative command. | None can reset the target account's password. |
| Inspect requests, logs, browser storage and server backups during setup and recovery with synthetic secrets. | Check answers stay local. Neither the complete document nor the content key reaches the server. Browser storage retains no recovery secrets. |

## Open decisions

Define the device proof and local authentication mechanism. Decide how
to replace a lost document or handle an interrupted code replacement.
Password policy and the content recovery mechanism remain open.
