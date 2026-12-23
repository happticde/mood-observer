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

## Planned verification

| Scenario | Expected result |
| --- | --- |
| Register the first and second users with separate invitations and no email address. | Both receive ordinary accounts. Neither can administer the instance through their account. |
| Submit a missing, invalid, revoked or expired code directly to the service, including at the 48-hour boundary. | No account is created, even on an empty instance. |
| Redeem the same code concurrently and replay it afterwards. | Exactly one account is created. |
| Close registration during redemption, then reopen. | Only a redemption committed before closure can succeed. All other outstanding codes stay invalid. Existing users can sign in. |
| Delete the last account while registration is closed. | Registration stays closed. No special setup route becomes available. |
| Inspect storage and logs after issuing and redeeming a synthetic code. | No plaintext code is retained. |
