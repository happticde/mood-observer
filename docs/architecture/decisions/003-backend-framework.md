# ADR-003 · Backend framework

Accepted. Start with one ASP.NET Core service on
[.NET 10 with long-term support](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)
and PostgreSQL. Integrated account management lets a household run the service
without deploying an external identity provider. See [ADR-004](004-account-sign-in.md)
for local accounts and optional external sign-in.

## What does the server actually do?

Clients own scoring, reminders and content encryption. The server authenticates
accounts, enforces device and resource permissions and relays encrypted changes.
An account reset must never unlock the user's old records. Every candidate
must meet [ADR-002](002-server-database.md), including background jobs.

## Alternatives

| Candidate | Account management | PostgreSQL integration | When to prefer it |
| --- | --- | --- | --- |
| ASP.NET Core | [Identity](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-api-authorization?view=aspnetcore-10.0) provides local account workflows. Use explicit [resource authorization](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/resource-based?view=aspnetcore-10.0) for device and sync access. | [Npgsql](https://www.npgsql.org/doc/basic-usage.html) supports explicit transactions. Entity Framework Core can manage schema migrations. | Local accounts, a typed [OpenAPI contract](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/openapi/overview?view=aspnetcore-10.0) and one self-hosted application service. |
| Go with pgx | Integrate a maintained account system or an external identity provider. | [BeginTxFunc](https://pkg.go.dev/github.com/jackc/pgx/v5#BeginTxFunc) scopes work to a transaction with commit or rollback. | A small relay if installations already depend on an external identity service. |
| Fastify with TypeScript | A local solution such as [Better Auth](https://better-auth.com/docs/integrations/fastify) is possible within the same process. | [node-postgres](https://node-postgres.com/features/transactions) requires one client throughout the transaction. | One language and [typed request schemas](https://fastify.dev/docs/latest/Reference/Type-Providers/) across the web stack justify an additional authentication integration. |
| Django | Built-in [authentication](https://docs.djangoproject.com/en/5.2/topics/auth/default/) and [administration](https://docs.djangoproject.com/en/5.2/ref/contrib/admin/) suit operator workflows. | [Atomic blocks](https://docs.djangoproject.com/en/5.2/topics/db/transactions/) scope access to account-owned rows. | Operator-facing account management becomes an early requirement. Personal content stays off admin screens. |

PostgreSQL enforces the same policies for all four candidates. The strongest
case for Go is the narrow server responsibility. The strongest case for
Fastify is avoiding a second language. Sharing scoring logic with the server
has little value because the server has no plaintext observations.

## Costs of the choice

- The project adds a C# toolchain. It must also protect and persist the
  [server's data protection keys](https://learn.microsoft.com/en-us/aspnet/core/security/data-protection/configuration/default-settings?view=aspnetcore-10.0)
  across container replacement. These keys must be separate from user content keys.
- Identity's [built-in bearer tokens](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-api-authorization?view=aspnetcore-10.0)
  are proprietary. Keep the choice of session transport separate from external
  sign-in. Enforce the [registration policy](005-instance-registration.md).
  Device approval and content recovery still require a security design.
- Keep account state out of reusable [database contexts](https://learn.microsoft.com/en-us/ef/core/performance/advanced-performance-topics#managing-state-in-pooled-contexts).
  Prefer a fresh context per operation initially. Connection pooling is
  independent. Make each [retry](https://learn.microsoft.com/en-us/ef/core/miscellaneous/connection-resiliency)
  repeat the entire transaction, including establishing account context.

## Evidence before adopting the implementation

1. Connect the separately published web client to a self-hosted instance
   with [third-party cookies blocked](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#third-party_cookies).
   Test login, expiry, logout and container restart without secrets in browser
   storage. Keep the offline unlock test independent of the server session.
2. Use the same transaction boundary for request handlers and background
   workers. Authenticate the operation, check device access and establish the
   account inside the transaction before accessing any protected record.
   Never accept the client payload as authority for the account.
3. Use a one-connection pool against a migrated PostgreSQL instance. Reproduce
   the [isolation cases](002-server-database.md#acceptance-evidence-for-v010)
   through the service. Replay an operation after a lost response and revoke
   a device before retrying. Verify both the stored rows and what each client
   receives. The [A1 integration test](../../agents/dev-env.md#pooled-account-isolation)
   covers the first migration and a worker retry after rollback. Lost
   responses and device revocation still need service-level checks.
