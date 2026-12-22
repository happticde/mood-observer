# Engineering discovery handoff

**Next topic.** Security architecture. Start with the first account and
registration policy on a new instance. Read [ADR-004](../architecture/decisions/004-account-sign-in.md)
and the [trust boundaries](../architecture/overview.md#who-can-read-the-content).
Linking, browser sessions, device enrollment and recovery remain open.

**Accepted.** The [product scope](../product/product-spec.md) passed validation.
The [decision index](../architecture/overview.md#client-strategy) covers
SvelteKit, PostgreSQL with row-level security, ASP.NET Core and local accounts
with optional OpenID Connect. External sign-in has no release target yet.
The [first daily use](../product/product-spec.md#first-daily-use) target is v0.2.0.

**Current boundary.** Work is local on `codex/product-discovery`. The private
[board](https://github.com/orgs/happticde/projects/3) has no tasks yet.
Publishing the branch or opening public issues and pull requests is deferred.
The [database experiment](../architecture/decisions/002-server-database.md#initial-evidence)
passed. The [application checks](../architecture/overview.md#evidence-required-before-daily-use)
still require a real service and migrations.
