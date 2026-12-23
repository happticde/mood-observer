# Mood Observer handoff

**Next session · F-017.** Check [B5](https://github.com/happticde/mood-observer/issues/10)
and the [device block tests](dev-env.md#device-blocks).
Confirm review and merge before [B6](https://github.com/happticde/mood-observer/issues/11).
How can [both password reset paths](../architecture/decisions/006-local-account-recovery.md#forgotten-passwords)
invalidate sessions while preserving offline work? Replace the test
challenge with a reset transaction that needs no live session.

**Security boundary.** Check the [service block](../architecture/security-architecture.md#temporary-device-blocks)
inside every transaction. Keep local work under the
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
