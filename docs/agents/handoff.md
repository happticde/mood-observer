# Mood Observer handoff

**Next session · F-018.** Check [B9](https://github.com/happticde/mood-observer/issues/14)
and the [conflict tests](dev-env.md#competing-device-changes).
Confirm review and merge before [C1](https://github.com/happticde/mood-observer/issues/15).
Can the [static client](../architecture/overview.md#what-must-work-when-the-server-is-unavailable)
start offline with both servers disconnected, unlock, record and undo
on desktop and Android? Check interrupted saves, quota failures, eviction,
account switches and stale workers. Keep vault keys out of workers.

**Security boundary.** Check blocks and [permanent removals](../architecture/security-architecture.md#permanent-device-removal)
inside every transaction. Keep [conflict restrictions](../architecture/security-architecture.md#competing-device-changes)
across restarts and check local work against the
[verified grant](../architecture/security-architecture.md#limited-pairing-and-a-separate-upgrade).
The [first writer](../architecture/security-architecture.md#one-writer-and-a-lost-reply)
uses a test encryption provider. The [protocol](../architecture/security-protocol.md#interrupted-enrollment)
remains a proposal. Check [history access](../architecture/decisions/008-device-identity-and-recovery.md#history-access).
Chrome and Brave declined persistence in the [offline experiment](../architecture/security-experiment.md#offline-restart-sequence).

**Tracking.** Use the [Mood Observer project](https://github.com/orgs/happticde/projects/3)
and [v0.1.0 issues](https://github.com/happticde/mood-observer/issues?q=is%3Aissue+milestone%3Av0.1.0)
for current work and dependencies. Keep progress in the linked issue.
Use the [local checks](dev-env.md) and [acceptance criteria](../architecture/implementation-plan.md#final-acceptance).
First daily use targets [v0.2.0](../product/roadmap.md).
