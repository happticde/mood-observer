# Engineering discovery handoff

**Next question.** Should v0.1.0 require database-enforced account isolation
in addition to application checks? Read [ADR-002](../architecture/decisions/002-server-database.md)
and [F-016](../product/feature-catalog.md#foundation-and-first-daily-use).
PostgreSQL is proposed. Record the decision and rationale before selecting
the server framework and designing device enrollment and recovery.

**Accepted.** The [product scope](../product/product-spec.md) passed validation.
[ADR-001](../architecture/decisions/001-clients.md) sets the client direction.
The [first daily use](../product/product-spec.md#first-daily-use) target is v0.2.0.

**Current boundary.** Work is local on `codex/product-discovery`. The private
[board](https://github.com/orgs/happticde/projects/3) has no tasks yet.
Publishing the branch or opening public issues and pull requests is deferred.
No application, security checks or database tests have run. The first
[planned checks](../architecture/overview.md#evidence-required-before-daily-use)
use synthetic accounts.
