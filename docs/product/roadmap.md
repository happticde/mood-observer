# Product roadmap

v0.2.0 aims to make the [first daily-use journeys](product-spec.md#first-daily-use)
work for the owner on desktop and Android. Internal testing with synthetic
records is the first step. Later increments remain proposals. Dates and
publication are open.

| Target | User outcome | Evidence to review |
| --- | --- | --- |
| v0.1.0 | The technical foundation supports a private space across devices. | Verify account isolation, encrypted sync, recovery and loss with synthetic data in [local desktop and Android checks](../architecture/implementation-plan.md#final-acceptance). |
| v0.2.0 | Record breaks away from home, sync at home and reflect on the day's signal. | Test both [first-use journeys](user-journeys.md) in a desktop browser and on Android. Measure capture from the phone's home screen before daily use. |
| v0.3.0 | Patterns of strain and recovery are visible. | Review contrasting histories with equal red-day counts and different distributions. |
| v0.4.0 | Optional recommendations and reminders support action. | Test dismissal, quiet hours, privacy and linked recording. |
| v0.5.0 | Users can reduce visual load and explore trends. | Verify manual and opt-in automatic Zen mode with accessible controls. |
| v1.0.0 | People can install and operate a stable open-source release. | Verify installation, updates, backup, recovery, export, deletion and the selected license. |
| v1.x | Trusted people can contribute with permission. | Verify separate grants, revocation, protected sharing and disagreement handling. |

Plan for the [additional mobile app](../architecture/overview.md#client-strategy)
from the start. Use early feedback on capture effort to schedule F-021.
The mobile app has no assigned release yet.

## Proposed v0.2.0 plan

v0.2.0 is our [first full AI Development Lifecycle (AIDLC) pilot](product-decisions.md#first-full-aidlc-pilot).
Use the [implementation plan](../architecture/implementation-plan-v0.2.0.md#work-packages)
for dependencies and checks. The owner judges two things separately.

- **Product.** Try [one day away from home](user-journeys.md#take-more-breaks-without-waiting-for-a-warning)
  in an [interactive prototype](../architecture/implementation-plan-v0.2.0.md#first-product-check)
  before building the integrated interface. After B4, try [one offline break
  through home sync](../architecture/implementation-plan-v0.2.0.md#integrated-owner-check-after-b4)
  on the integrated phone and desktop. Keep a break one tap away while
  the [chosen device](user-journeys.md#choose-where-to-offer-the-self-check)
  offers the voluntary self-check. Repeat on the integrated app. The owner
  should be able to tell what is pending, correct a break after sync and
  [explain an unexpected result](user-journeys.md#notice-a-difference-before-it-becomes-routine).
- **Process.** Start automated [pull request and merge checks](../architecture/implementation-plan-v0.2.0.md#checks-before-and-after-merge)
  early. Collect [process evidence](../architecture/implementation-plan-v0.2.0.md#development-process)
  on each task. Follow the same example through independent review, verified
  delivery, [home operation](../architecture/implementation-plan-v0.2.0.md#home-operation-and-personal-use)
  and feedback. Keep publication manual. Track the pilot review separately
  from release acceptance.

## First review after daily use

Use the [two independent outcomes](product-spec.md) to review the experience.
Ask what made it easier to take a break and what the user noticed about the
daily signal. A person can benefit from either outcome. If recording itself
adds pressure, prioritize reducing friction before adding features.

Update the [catalog](feature-catalog.md) and [decisions](product-decisions.md)
with the product owner's conclusions. Keep private observations out of the
repository. Use the [pilot review](../architecture/implementation-plan-v0.2.0.md#learning-from-the-pilot)
to choose a process improvement or explain what to keep. Give the next
iteration a concrete way to check that decision.

## Open decisions

- **Before processing personal data.** Review the [architecture proposal](../architecture/overview.md)
  and define the threat model, trusted clients, metadata limits, device
  enrollment and recovery. Review export, migration, deletion and offline
  conflicts. Verify [local accounts](../architecture/decisions/006-local-account-recovery.md)
  in the owner's intended setup using synthetic records.
- **Before daily use.** Verify the [offline zone change](user-journeys.md#record-offline-during-a-time-zone-change)
  and [provisional signal](user-journeys.md#request-access-to-earlier-observations)
  journeys. Check that the [first daily self-check](user-journeys.md#notice-a-difference-before-it-becomes-routine)
  works after offline restart without exposing the result early.
- **Before trend scoring.** Choose rolling or calendar windows, gap handling,
  event credit limits, weights and thresholds. Revisit the [domain examples](domain-model.md).
- **Before optional external sign-in (F-022).** Define [account creation and linking](../architecture/decisions/004-account-sign-in.md#open-decisions).
- **Before distribution.** Choose the open-source license and document supported
  self-hosting modes. Standalone delivery has no committed date.

## Deferred work

Schedule dedicated accessibility improvements and manual keyboard, screen
reader and color-independent checks after the other planned project work.
The owner assigned this work the lowest priority in
[D-054](product-decisions.md#accessibility-priority). It has no target release.
