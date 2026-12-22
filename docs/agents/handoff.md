# Engineering discovery handoff

**Next question.** Must self-hosted installations work with local accounts
and no external identity provider? Review [ADR-003](../architecture/decisions/003-backend-framework.md).
ASP.NET Core is proposed. Device enrollment, recovery and browser sessions
still need a security design.

**Accepted.** The [product scope](../product/product-spec.md) passed validation.
[ADR-001](../architecture/decisions/001-clients.md) sets the client direction.
[ADR-002](../architecture/decisions/002-server-database.md) requires PostgreSQL
row-level security and isolation tests from v0.1.0.
The [first daily use](../product/product-spec.md#first-daily-use) target is v0.2.0.

**Current boundary.** Work is local on `codex/product-discovery`. The private
[board](https://github.com/orgs/happticde/projects/3) has no tasks yet.
Publishing the branch or opening public issues and pull requests is deferred.
The [database experiment](../architecture/decisions/002-server-database.md#initial-evidence)
passed. The [application checks](../architecture/overview.md#evidence-required-before-daily-use)
still require a real service and migrations.
