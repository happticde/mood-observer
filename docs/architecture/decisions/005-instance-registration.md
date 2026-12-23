# ADR-005 · Instance setup and registration

Accepted for [private accounts (F-016)](../../product/feature-catalog.md#foundation-and-first-daily-use)
in v0.1.0. Registration is invitation-only by default. The first
[local account](004-account-sign-in.md) follows the same process as every
later account and receives ordinary user rights. The number of accounts
never determines registration policy. Deleting the last account leaves
the current policy in place.

## Responsibilities

| Role | Authority |
| --- | --- |
| Instance operator | Deploy and maintain the service without needing a personal account. |
| Instance administrator | Manage accounts, invitations and registration policy. [Password resets](006-local-account-recovery.md#forgotten-passwords) remain with the user. |
| User | Manage personal content and authorize access to it on their devices. |

One person can hold multiple roles. Neither operating the service nor
administering accounts grants permission to decrypt anyone else's content,
approve their devices or bypass [user-controlled recovery](../overview.md#who-can-read-the-content).

In v0.1.0, access to administrative console commands determines who can
administer the instance. Registration never grants that access. A web
administration interface is planned for a later release.

## Invitation lifecycle

1. The administrator generates a cryptographically random code at the
   console and chooses a secure way to deliver it. The server stores only
   a hash of the code. Keep the code out of logs and browser storage.
2. Anyone holding the code can redeem it once in the browser within
   48 hours of issuance. It is not bound to a person or email address.
   Registration requires no email address or mail server. A forwarded
   or stolen code lets someone else claim the invitation first.
3. The service checks the policy and code, creates the account and consumes
   the invitation in one transaction. Enforce this on every registration
   path, including any exposed [ASP.NET Core Identity endpoints](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-api-authorization?view=aspnetcore-10.0).
4. An administrator can revoke any pending invitation. Closing registration
   blocks new accounts and permanently revokes all pending invitations in
   the same operation. Reopening requires fresh invitations. Existing users
   can still sign in while registration is closed.

## Registration console

The [registration migration](../../../server/migrations/002_registration.sql)
requires a separate `mood_admin` role for the PostgreSQL console. Apply it
as `mood_migration` in one transaction. Use a private, unrecorded console
and run each command in its own transaction. Keep the invitation ID for
revocation. Deliver the code securely after commit. Never put it in a URL
or a command. Issuing while closed returns no rows.

| Action | Console command as `mood_admin` |
| --- | --- |
| Check the policy | `SELECT is_open FROM mood.registration_policy` |
| Issue an invitation | `SELECT * FROM mood.issue_invitation()` |
| List unexpired invitations | `SELECT id, issued_at FROM mood.invitations WHERE mood.invitation_current(issued_at, clock_timestamp())` |
| Revoke by ID | `SELECT mood.revoke_invitation('<invitation-id>')` |
| Close and revoke all invitations | `SELECT mood.set_registration(false)` |
| Reopen for fresh invitations | `SELECT mood.set_registration(true)` |

The [service](../../../server/registration/Registration.cs) accepts the
invitation `code` at `POST /registration-scope`. A valid code returns the
instance and reserved internal account identifiers. The invitation remains
unused. See [first enrollment](../security-architecture.md#first-enrollment).

Send only `username`, `password`, `code`, `commitment` and `verifier` in
the JSON body of `POST /register`. The service obtains the account identifier
from the invitation and stores both digests in the creation transaction.
It returns an empty 201 response on creation and 400 for rejected credentials
or an invalid invitation. Keep request bodies and query strings out of
diagnostics. The [Identity store](../../../server/registration/RegistrationStore.cs)
uses `mood_runtime`, which cannot manage invitations or write account rows
directly. The initial digest lookup avoids hashing passwords for invalid codes.

The final database function [locks](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS)
the policy row and rechecks expiry against the
[current clock](https://www.postgresql.org/docs/17/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT).
It deletes the invitation and inserts the account together. A username
collision rolls back both changes. Issuance updates the same policy row
so a closure using a stale snapshot fails. After a
[serialization failure](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-REPEATABLE-READ),
retry the whole transaction before treating registration as closed.

## Planned verification

Run the [A2 integration checks](../../agents/dev-env.md#invitation-registration).
Verify actual sign-in during closure in [A3](../implementation-plan.md#a3).

| Scenario | Expected result |
| --- | --- |
| Register the first and second users with separate invitations and no email address. | Both receive ordinary accounts. Neither can administer the instance through their account. |
| Submit a missing, invalid, revoked or expired code directly to the service, including at the 48-hour boundary. | No account is created, even on an empty instance. |
| Redeem the same code concurrently and replay it afterwards. | Exactly one account is created. |
| Close registration during redemption, then reopen. | Only a redemption committed before closure can succeed. All other outstanding codes stay invalid. Existing users can sign in. |
| Delete the last account while registration is closed. | Registration stays closed. No special setup route becomes available. |
| Inspect storage and logs after issuing and redeeming a synthetic code. | No plaintext code is retained. |
