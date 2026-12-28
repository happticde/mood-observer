# Mood Observer handoff

**[v0.2.0 pilot](../architecture/implementation-plan-v0.2.0.md).** Follow one
break from offline capture to sync at home and an explained daily signal.
The [milestone](https://github.com/happticde/mood-observer/milestone/2)
tracks the [16 work packages](../architecture/implementation-plan-v0.2.0.md#work-packages),
[R1 acceptance](https://github.com/happticde/mood-observer/issues/67) and
[R2 manual release preparation](https://github.com/happticde/mood-observer/issues/84).

**On resumption.** The planning branch `codex/v020-private-use-plan` covers
documentation only. Check the working tree, its pull request and the actual
`main` revision. Before selecting work, verify the [live project](https://github.com/orgs/happticde/projects/3),
linked pull requests and [GitHub Actions](https://github.com/happticde/mood-observer/actions).
Keep one implementation issue active.

- **First engineering task · [A1 #68](https://github.com/happticde/mood-observer/issues/68).**
  [PR #66](https://github.com/happticde/mood-observer/pull/66) had no automatic
  checks. Run the [fast checks](dev-env.md#fast-checks-for-continuous-integration)
  on pull requests and pushes to `main`. Demonstrate a controlled failure
  and correction, then verify the actual merge run separately.
- **First product task · [A2 #69](https://github.com/happticde/mood-observer/issues/69).**
  A2 is independent of A1. Before integrating the interface, let the owner
  [try the synthetic prototype](../architecture/implementation-plan-v0.2.0.md#first-product-check).
  Preserve [D-044 through D-046](../product/product-decisions.md#first-use-at-home-and-away).
  Leave [result visibility, switching devices offline and overlapping impressions](../architecture/implementation-plan-v0.2.0.md#decisions-to-test-before-implementation)
  open for that walkthrough.

**Outside the milestone.** [P1 #85](https://github.com/happticde/mood-observer/issues/85)
requires the home rehearsal, [independent security evidence](../architecture/security-architecture.md#evidence-still-required)
and separate owner decisions on home operation and personal data. Collect
[process evidence](../architecture/implementation-plan-v0.2.0.md#learning-from-the-pilot)
from the first accepted example. Keep [P2 #86](https://github.com/happticde/mood-observer/issues/86)
open across publication for the owner's review after roughly two weeks of
private use. Keep personal observations and usage dates private.

**Previous release.** [#2](https://github.com/happticde/mood-observer/issues/2)
records verified publication of [v0.1.0](https://github.com/happticde/mood-observer/releases/tag/v0.1.0)
from [2c81fa1](https://github.com/happticde/mood-observer/commit/2c81fa10dd214add5de2c42efd2cb065063b67b2).
Include the later [workflow change](https://github.com/happticde/mood-observer/pull/65)
when reviewing the next candidate against that tag.

**Security boundary.** Check blocks and [permanent removals](../architecture/security-architecture.md#permanent-device-removal)
inside every transaction. Keep [conflict restrictions](../architecture/security-architecture.md#competing-device-changes)
across restarts and check local work against the
[verified grant](../architecture/security-architecture.md#limited-pairing-and-a-separate-upgrade).
The [first writer](../architecture/security-architecture.md#one-writer-and-a-lost-reply)
uses a test encryption provider. The [protocol](../architecture/security-protocol.md#interrupted-enrollment)
remains a proposal. Check [history access](../architecture/decisions/008-device-identity-and-recovery.md#history-access).
Chrome and Brave declined persistence in the [offline experiment](../architecture/security-experiment.md#offline-restart-sequence).
