# ADR-002 · Server database

Proposed for discussion. PostgreSQL is the current recommendation for the
sync service. Browser and mobile storage are separate decisions.

## What changed in the comparison?

The first proposal favored the simplest installation. SQLite still fits
the expected write volume of a small instance. The stronger argument for
PostgreSQL comes from [F-016](../../product/feature-catalog.md), which requires
isolation across accounts, including background jobs and retries.

Consider a sync worker that accidentally omits its account filter. Even when
the payload is encrypted, the worker could return another account's records,
reveal activity or overwrite a pending change. PostgreSQL can enforce a second
check on the affected rows when the authenticated account context is correct.

| Criterion | SQLite | PostgreSQL |
| --- | --- | --- |
| Small self-hosted instance | One local file and no database service. Short writes can queue behind a [single writer](https://sqlite.org/whentouse.html). | Another service, persistent storage, credentials, backups and [major version upgrades](https://www.postgresql.org/docs/current/upgrading.html). |
| Missed account filter | Enforce ownership in application queries and schema constraints. | Add [row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) to the same application checks. |
| Verification | Test all application paths and [database restore](https://sqlite.org/backup.html). | Also test role privileges, connection reuse, policies after migrations and [complete backups](https://www.postgresql.org/docs/current/app-pgdump.html). |
| Future sharing | Add explicit recipient grants to application queries. | Test grants in both the application and database policies before enabling sharing. |

## Recommendation and limits

Choose one server database. Prefer PostgreSQL if we will implement and test
row-level security for account-owned sync records from v0.1.0. If simple
single-process hosting takes priority and we would skip those policies,
choose SQLite. No measured bottleneck justifies PostgreSQL on throughput alone.

If ASP.NET Core is selected, evaluate [Npgsql](https://www.npgsql.org/efcore/).
Supporting both engines would require [separate Entity Framework Core migrations](https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/providers)
and verification for each. Keep client storage independent of that choice.

Use a runtime role that cannot own or administer the protected tables,
bypass the policies or truncate the tables. Separate migration and backup
access. Derive the account from the authenticated operation. Limit its scope
to the [current transaction](https://www.postgresql.org/docs/current/functions-admin.html).
Apply [read and write policies](https://www.postgresql.org/docs/current/sql-createpolicy.html)
to existing and incoming rows. Deny access with missing context.

These policies cannot correct an application that supplies the wrong account.
A privileged operator can bypass them. End-to-end encryption, device approval
and application authorization remain mandatory.

## Acceptance evidence for v0.1.0

Use a disposable real database and synthetic data. These tests are planned.

1. Reuse one pooled connection for account A, account B, no account, then A.
   Repeat after a rollback and with a retried background job.
2. With the runtime role, omit the application filter deliberately. Reads
   return only owned records. Cross-account updates and deletions affect zero
   rows. Foreign inserts and ownership changes fail. Missing context grants
   no reads or writes.
3. Check retries with equal operation identifiers on different accounts.
   Reject revoked devices at the service boundary.
4. Repeat after migration and restore. Verify both accounts were backed up
   completely and the restored service still enforces the policies.
