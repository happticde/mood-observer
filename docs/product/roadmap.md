# Product roadmap

v0.2.0 targets the first integrated version for internal testing and the
[first daily-use journeys](product-spec.md#first-daily-use). Later increments
remain proposals. Dates and publication are open.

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

## First review after daily use

Use the [two independent outcomes](product-spec.md) to review the experience.
Ask what made it easier to take a break and what the user noticed about the
daily signal. A person can benefit from either outcome. If recording itself
adds pressure, prioritize reducing friction before adding features.

Update the [catalog](feature-catalog.md) and [decisions](product-decisions.md)
with the product owner's conclusions. Keep private observations out of the
repository. Separately review which specifications and checks helped the team
and where time was lost.

## Open decisions

- **Before processing personal data.** Review the [architecture proposal](../architecture/overview.md)
  and define the threat model, trusted clients, metadata limits, device
  enrollment and recovery. Review export, migration, deletion and offline
  conflicts. Define [account creation and linking](../architecture/decisions/004-account-sign-in.md#open-decisions).
- **Before daily use.** Verify the [offline zone change](user-journeys.md#record-offline-during-a-time-zone-change)
  and [provisional signal](user-journeys.md#request-access-to-earlier-observations)
  journeys. Define when to offer the self-check and how to keep the result
  hidden until the user chooses.
- **Before trend scoring.** Choose rolling or calendar windows, gap handling,
  event credit limits, weights and thresholds. Revisit the [domain examples](domain-model.md).
- **Before distribution.** Choose the open-source license and document supported
  hosting modes. Hosted service and standalone delivery have no committed date.
