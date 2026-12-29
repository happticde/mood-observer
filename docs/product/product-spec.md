# Mood Observer product specification

The product owner approved the Product Validation Gate on 2026-12-22.
The [owner's private daily use](product-decisions.md#private-use-and-development-practice)
on desktop and Android is the first target for v0.2.0.

## Who this helps

People can get used to a sustained workload and gradually change what they
consider normal. A person may also know which breaks help them, yet rarely
take one on a busy day. Mood Observer helps people notice those patterns
and act on their own terms.

Users define their own signs of balance, strain and overload. They can record
an observation, see why the day has a particular color and choose
what to do next. The colors describe personal rules. They carry no clinical
interpretation.

## What counts as success

Either outcome is valuable on its own. Both can occur on the same day.

| Outcome | Question for the first daily-use review | Possible evidence |
| --- | --- | --- |
| More self-initiated recovery | Did I actually take more breaks or do more of the recovery activities I chose than before? | A concrete change in routine, even when the daily color agrees with my impression |
| Greater awareness | Did a difference between how I felt and what I recorded prompt reflection? | A user notices an unexpected yellow or especially red signal and can explain why it appeared |

Before trying the app, optionally describe a typical day in a private note.
After roughly two weeks, compare similar days and recall one concrete example.
Ask whether the app helped, added pressure or was hard to use on difficult days.
More entries alone may reflect better logging. Missing entries say nothing
about whether an activity happened. A discrepancy alone does not establish
which perspective was more accurate.

No daily targets, streaks, mandatory surveys or automatic reporting. Keep
personal histories and check-ins private. Use synthetic examples in public
issues and tests. Evaluate the development process separately from user outcomes.

## First daily use

Set up personal indicators on the phone or in a desktop browser without
installation. [Pair the phone at home](user-journeys.md#pair-a-phone-at-home)
with one QR scan and one local password on the phone. Approve with the
local password for Mood Observer on the desktop. Away from home, record and
correct events offline. At home, sync even if the desktop is closed. Once
the paired browser is locally unlocked, [sign in for sync](user-journeys.md#sign-in-for-sync-after-local-unlock)
with just the account username and account password. The desktop receives
changes when it next connects.

Choose [one device](product-decisions.md#first-use-at-home-and-away) to
offer a voluntary self-check after unlock on the first opening of the day.
When users [switch to the current device](product-decisions.md#switching-the-daily-prompt),
apply the choice immediately and warn that the previous device may still
ask until it syncs. Keep manual access on other devices and let users
disable automatic prompts.

On every device, [keep the daily signal hidden](product-decisions.md#when-to-show-the-daily-signal)
until the user answers or explicitly skips for that day. This includes
provisional results, save confirmations and screen reader announcements.
If the user answers independently on two devices, [list both impressions](product-decisions.md#comparing-independent-impressions)
one below the other, newest first. Show each time, device and original
signal separately from the current daily signal.

A repeatable green break remains available while the prompt is visible.
Recording a break leaves the self-check unanswered. By default, hold an
indicator to record it. Users can [enable single tap](product-decisions.md#a2-feedback-on-ten-indicators)
in personal preferences.

The initial usability target is one tap or click in under five seconds for
a configured action on the open app screen with single tap enabled. Test
this on both device types, including offline. Also try the default gesture
and check for accidental entries. Require no typing or confirmation for routine entries.
Separately, measure the effort to record a break starting on the phone's
home screen with the app closed. Use this baseline to evaluate mobile shortcuts.

## Boundaries

- Support open-source self-hosting and keep accounts separate. The owner
  has no plans to run a commercial service or host other people's records.
  An independent local mode remains an option.
- Require end-to-end encryption from the first release. Operators must be
  unable to read personal content, including self-checks, actions, derived
  signals and shared observations. Calculate signals on authorized devices.
  Explain the [risk of a hidden revocation](../architecture/decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation)
  when a device still holds an older key. Document unavoidable metadata separately.
- Give each user a personal recovery key, a way to authorize another device
  and encrypted backup and restore. Support export, migration and deletion.
- Give the first browser full history after [local recovery verification
  and activation](user-journeys.md#set-up-the-first-browser). Additional
  devices receive the current configuration and access from the start of
  their authorization day in the [user's time zone](domain-model.md#calendar-days-and-corrections).
  Offer a separate
  [request for earlier history](user-journeys.md#request-access-to-earlier-observations).
- Keep decisions with the user. Recommendations, reminders, sharing and
  automatic interface changes require user choice.
- Provide calm, accessible light and dark views with limited motion.
  Pair color with text and symbols. Avoid
  blame, rewards for logging or penalties for inactivity.

## Approved scope and next review

The approval covers the [journeys](user-journeys.md), [feature catalog](feature-catalog.md),
[domain model](domain-model.md), [decisions D-001 through D-025](product-decisions.md)
and [initial roadmap](roadmap.md) as the basis for engineering. Later targets
remain provisional. Revisit both outcomes after first daily use.

After approval, [D-026 through D-041](product-decisions.md#clarification-after-product-validation)
clarified browser access, mobile strategy, lock-screen actions and the
recovery check before the first personal observation. Enrolled devices
can work offline indefinitely and sync at different times. Users can
review security changes and continue local work during device conflicts.
Offline entries keep their assigned day. New devices can record with
verified settings while results are provisional. After total loss of
trusted device state, recovery requires fresh approval of returning devices.
The [architecture proposal](../architecture/overview.md) is under discussion.
Engineering verification and release approval are separate steps.
