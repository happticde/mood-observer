# Product roadmap

v0.2.0 aims to make the [first daily-use journeys](product-spec.md#first-daily-use)
work for the owner on desktop and Android. Internal testing with synthetic
records is the first step. Later increments remain proposals. Dates and
publication are open.

| Target | User outcome | Evidence to review |
| --- | --- | --- |
| v0.1.0 | The technical foundation supports a private space across devices. | Verify account isolation, encrypted sync, recovery and loss with synthetic data in [local desktop and Android checks](../architecture/implementation-plan.md#final-acceptance). |
| v0.2.0 | A person can record actions and reflect on a daily signal. | Test both [first-use journeys](user-journeys.md) in a desktop browser and on Android with the web app. Measure capture from the phone's home screen before daily use. |
| v0.3.0 | Patterns of strain and recovery are visible. | Review contrasting histories with equal red-day counts and different distributions. |
| v0.4.0 | Optional recommendations and reminders support action. | Test dismissal, quiet hours, privacy and linked recording. |
| v0.5.0 | Users can reduce visual load and explore trends. | Verify manual and opt-in automatic Zen mode with accessible controls. |
| v1.0.0 | People can install and operate a stable open-source release. | Verify installation, updates, backup, recovery, export, deletion and the selected license. |
| v1.x | Trusted people can contribute with permission. | Verify separate grants, revocation, protected sharing and disagreement handling. |

Plan for the [additional mobile app](../architecture/overview.md#client-strategy)
from the start. Use early feedback on capture effort to schedule F-021.
The mobile app has no assigned release yet.

## Proposed v0.2.0 plan

Apply [D-042 and D-043](product-decisions.md#private-use-and-development-practice)
to both journeys. Use one reviewable change at a time. Split the work below
into tasks with an acceptance example before implementation.

1. **Make checks visible.** Run the [fast tests](../agents/dev-env.md#fast-checks-for-continuous-integration)
   in GitHub Actions on pull requests to `main` and after merge. Demonstrate
   a failed check and its correction. Keep the workflow read-only.
   Add [database isolation](../agents/dev-env.md#pooled-account-isolation)
   and a browser test of the first journey as each becomes reproducible.
   Keep the [manual release workflow](../agents/dev-env.md#publishing-an-accepted-release)
   separate.
2. **Connect one break across devices.** Start with an invitation, verify
   both recovery secrets and authorize a phone. Record a synthetic break
   offline, reopen offline, unlock and sync twice. Open the desktop browser
   later and see one break in the ordinary list. Verify that a different
   account's pending edit survives. This connects the previously separate
   [offline](../agents/dev-env.md#offline-recording-and-restart) and
   [authenticated sync](../agents/dev-env.md#alternating-writers-and-confirmed-import) checks.
3. **Make recording personal (F-001, F-002).** Configure a repeatable break
   on desktop and use it on the phone. Preserve the original meaning after
   edits. Record seven breaks, undo one and see six on both devices. A daily
   selection toggles. Check [date corrections](user-journeys.md#record-offline-during-a-time-zone-change).
   A device with access to both days can move a record. A restricted phone
   can see only the permitted result and cannot move it beyond its access.
4. **Explain today's result (F-003, F-015).** Check all [daily rules](domain-model.md#daily-signal)
   offline. Offer a voluntary impression before revealing the signal.
   Skipping or disabling it leaves recording and scoring unchanged.
   A late red entry replaces provisional green in the live result. The
   saved comparison still shows provisional green.
5. **Verify the experience.** On one reviewed, merged candidate, run both
   journeys with synthetic data in a desktop tab and on a physical Android
   device. Check one tap or click in under five seconds online and offline
   in the open app. Measure the [closed-app start](../architecture/overview.md#one-recording-flow)
   separately. Report outstanding [evidence before personal use](../architecture/security-architecture.md#evidence-still-required)
   explicitly. A passing build alone cannot establish readiness.

## First review after daily use

Use the [two independent outcomes](product-spec.md) to review the experience.
Ask what made it easier to take a break and what the user noticed about the
daily signal. A person can benefit from either outcome. If recording itself
adds pressure, prioritize reducing friction before adding features.

Update the [catalog](feature-catalog.md) and [decisions](product-decisions.md)
with the product owner's conclusions. Keep private observations out of the
repository. Separately review the development process. Trace one change from
the owner's intent to the automated checks and actual use. Which defect did
the checks catch or miss? Which manual step should change next time?

## Open decisions

- **Before processing personal data.** Review the [architecture proposal](../architecture/overview.md)
  and define the threat model, trusted clients, metadata limits, device
  enrollment and recovery. Review export, migration, deletion and offline
  conflicts. Verify [local accounts](../architecture/decisions/006-local-account-recovery.md)
  in the owner's intended setup using synthetic records.
- **Before daily use.** Verify the [offline zone change](user-journeys.md#record-offline-during-a-time-zone-change)
  and [provisional signal](user-journeys.md#request-access-to-earlier-observations)
  journeys. Define when to offer the self-check and how to keep the result
  hidden until the user chooses.
- **Before trend scoring.** Choose rolling or calendar windows, gap handling,
  event credit limits, weights and thresholds. Revisit the [domain examples](domain-model.md).
- **Before optional external sign-in (F-022).** Define [account creation and linking](../architecture/decisions/004-account-sign-in.md#open-decisions).
- **Before distribution.** Choose the open-source license and document supported
  self-hosting modes. Standalone delivery has no committed date.
