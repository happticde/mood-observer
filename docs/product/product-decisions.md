# Product decisions

The [product review](product-spec.md) approved D-001 through D-025.
The [roadmap](roadmap.md) proposes release sequencing. Numbers identify decisions
independently of [feature IDs](feature-catalog.md).

| ID | Direction | Reason |
| --- | --- | --- |
| D-001 | Adopt the [Appsfactory AI Development Lifecycle](https://web.archive.org/web/20260716132122/https://www.appsfactory.de/en/our-cases/aidlc-whitepaper) incrementally. | Test both product value and the development process through actual use. |
| D-002 | The most critical active indicator determines the daily color. | Positive events must never conceal a red observation. |
| D-003 | Hide advanced controls until requested. | Routine use must be possible with minimal effort. |
| D-004 | Account for frequency, duration, direction and recovery. | Six consecutive red days differ from six isolated ones. |
| D-005 | Only green days count as recovery. | Yellow still indicates strain. |
| D-006 | Start with a revisable load model. | Longer periods of strain should remain visible after a single good day. |
| D-007 | Show daily, monthly and yearly perspectives. | Immediate and longer-term patterns can differ. |
| D-008 | Warn separately about missing observations. | Absence of entries deserves attention without inventing evidence. |
| D-009 | Build an open-source product for self-hosting and multiple users, with possible future hosting. | Helping people is the primary objective. |
| D-010 | Support trusted observers and voluntary sharing later. | A person's sense of normal can shift. |
| D-011 | Keep perspectives separate and flag critical disagreements pending reflection. | Important input should be hard to miss without overriding personal records. |
| D-012 | Let users prepare optional responses to yellow and red. | Choosing an action in advance can lower effort later. |
| D-013 | Treat phone and desktop as equally important. | Recording should be possible wherever the user is. |
| D-014 | Support daily selections and repeated timestamped events. | Several distributed breaks differ from one break. |
| D-015 | Allow an action to link to an indicator. | One confirmation should suffice for recording a completed action. |
| D-016 | Offer configurable preventive reminders. | Timely prompts may help, but additional pressure undermines the goal. |
| D-017 | Start with server-backed synchronization and offline capture. Preserve a future standalone path. | Users need control over where data lives. |
| D-018 | Require end-to-end encryption from the first release. | Operating an instance must give no access to personal content. |
| D-019 | Accept irreversible loss when every recovery path is lost. | The operator must have no recovery bypass. Allow a fresh start. |
| D-020 | Combine a calm home screen, optional analysis and Zen mode. | Detailed exploration and quick recording need different interfaces. |
| D-021 | Default to manual Zen mode with optional automation. | The user decides when the interface changes. |
| D-022 | Begin daily use at v0.2.0. | Experience should influence subsequent priorities early. |
| D-023 | Count useful reflection on unexpected signals, especially red, as success. | Personal rules can reveal a change in what feels ordinary. |
| D-024 | Include a voluntary self-check before revealing the signal in v0.2.0. | Capture the first impression without influencing the calculation. |
| D-025 | Count more self-initiated recovery actions as an independent success. | Acting more often is valuable even without a surprising signal or a recommendation. |

## Clarification after product validation

| ID | Direction | Reason |
| --- | --- | --- |
| D-026 | Support the full desktop workflow in a browser without installation. Favor cross-platform mobile access and prioritize Android if a separate app is needed. | D-013 calls for equal access on phone and desktop. Requiring desktop software would add an unnecessary step. |
| D-027 | Start with a Progressive Web App (PWA). Design for an additional cross-platform mobile app from the outset, targeting Android first. Plan widgets, quick actions and interactive notifications. | Opening the app to record every break adds friction precisely when people have little energy to spare. |
| D-028 | By default, configured quick actions require an unlocked phone and no separate app unlock. Users can allow individual actions on the lock screen and revoke each one independently. | Each user decides which actions are convenient and appropriate to expose on a locked device. |
| D-029 | Before the first personal observation, verify selected parts of both secrets from the saved [recovery document](../architecture/decisions/006-local-account-recovery.md#one-recovery-document) locally. | Catch an incomplete backup before the user builds a history they could lose under D-019. |
| D-030 | Allow enrolled devices to work offline indefinitely after local unlock. Explain the [limits of device revocation](../architecture/decisions/007-device-revocation.md#what-revocation-protects). | A prolonged outage must not lock users out of their local history. A disconnected device can retain access to existing copies. |
| D-031 | Treat authorized devices as equals. Let them sync at different times without a primary device or independent confirmation service. Accept the [risk of a withheld revocation](../architecture/decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation). | Users can alternate between phone and desktop without keeping either available for the other. Each device enforces the revocations it has verified. |
| D-032 | Preserve verified revocations over conflicting approvals. During [unresolved conflicts](../architecture/decisions/007-device-revocation.md#conflicting-device-changes), pause personal uploads and new approvals while retaining local use and security review. | A competing approval must not restore revoked access or expose pending observations. |
| D-033 | Provide a [personal security log](../architecture/decisions/007-device-revocation.md#personal-security-log) and in-app notices for particularly important changes on reachable authorized devices. | Users need to recognize unexpected changes without exposing their observations or secrets. |
| D-034 | Give each additional device the current configuration and observations from the start of its authorization day onward. Let users [request full history](user-journeys.md#request-access-to-earlier-observations) from a full-history device or recover it after reauthentication with their content recovery key. | All entries on the first day can contribute to the signal while earlier history stays private by default. |
| D-035 | Limit permanent revocation of a full-history device to another full-history device or the content recovery path. Extend [last-device protections](../architecture/decisions/007-device-revocation.md#who-can-change-device-access) to the last full-history device. | An active limited device cannot replace the user's last route to earlier history. |
| D-036 | Grant the first device full history access automatically after initial setup and verification of both recovery secrets. | The user needs a way to approve later history requests without a permanent primary device. |
| D-037 | Use one user-selected [time zone](domain-model.md#calendar-days-and-corrections) across devices. Suggest the local zone at setup. Later zone changes preserve assigned days and existing access boundaries. | A trip or different device clock settings must not regroup existing observations or change who can read them. |
| D-038 | Apply history access to the effective observation date. Limited devices may create, correct and delete only within their grant. Check both dates on a move. | Corrections can change visibility without disclosing earlier versions or allowing edits to inaccessible history. |
| D-039 | Keep the [day shown at offline capture](domain-model.md#calendar-days-and-corrections) during a zone change. Apply the verified change to subsequent captures. Offer an explicit correction when the days differ. | A silent move can change the signal and who can read an entry. Devices may temporarily assign different days to the same instant. |
| D-040 | Let a newly authorized device record with verified current configuration while [eligible history is pending](user-journeys.md#request-access-to-earlier-observations). Mark the result as provisional until known gaps close. Allow any capable authorized device or user-controlled recovery to supply missing keys. | Recording need not wait for the original writer. A late observation may change the result. |
| D-041 | After [loss of all trusted device state](user-journeys.md#recover-after-losing-all-trusted-device-state), recover available history with the saved content key after reauthentication. Start future writes with just one fresh enrollment. Require fresh approval for every returning device. | An authentic but outdated device list may omit a revocation. Repeating enrollment protects future observations. |

### First browser setup

The owner [accepted the separate B1 example](https://github.com/happticde/mood-observer/issues/71#issuecomment-8167823166)
before integration. Apply D-029 and D-036 in four steps. Check the invitation,
save one document, check one group from each part locally and finish at home.
The [first browser journey](user-journeys.md#set-up-the-first-browser)
distinguishes a checked copy from a completed activation. Refused saves
must never appear later. Keep setup out of routine recording.

## Private use and development practice

The owner clarified these priorities while planning v0.2.0. They refine
D-001, D-009 and D-022. The existing privacy and recovery decisions still apply.

| ID | Direction | Reason |
| --- | --- | --- |
| D-042 | Build for the owner's private daily use first. Keep self-hosting and support for separate accounts. Exclude commercial operation and hosting other people's data from the product goal. | Evaluate the product against the owner's routine and the effort of running it personally. |
| D-043 | Learn the [Appsfactory AI Development Lifecycle](https://www.appsfactory.de/en/our-cases/aidlc-whitepaper) by applying it. Explain significant adaptations and make repeatable checks part of [continuous integration](../../AGENTS.md#continuous-integration) on GitHub. | The owner should be able to follow a decision from intent to verification and see which checks ran without having to request automation each time. |

## First use at home and away

These v0.2.0 choices clarify D-017, D-024, D-030, D-037 and D-042.

| ID | Direction | Reason |
| --- | --- | --- |
| D-044 | On the device chosen under D-046, offer the optional self-check on the first opening of each day in the account's time zone. Allow skipping and keep quick recording available before answering. | Capture a first impression without making it a condition for recording a break. |
| D-045 | Use the owner's home server for synchronization. Authorized devices record offline away from home and sync when the server is reachable again at home. | A break away from home should take the same effort as one at home. No remote access to the home network is required. |
| D-046 | Offer the automatic self-check on one device chosen by the user. On all other devices the user can open it manually. Keep the option to disable the prompt. | A disconnected phone should not prompt again just because it has not received the desktop response. The choice affects prompting only. Devices keep equal sync rights under D-031. |

## First full AIDLC pilot

| ID | Direction | Reason |
| --- | --- | --- |
| D-047 | Use v0.2.0 for the [first full AI Development Lifecycle pilot](../architecture/implementation-plan-v0.2.0.md). Validate an interactive prototype early. Trace the same journeys through automated checks, independent review, home operation and the owner's feedback. | Apply D-001 and D-043 to an entire iteration. Learn whether the app helps in daily life and which development practices to keep or change. |

After B1, the owner clarified how to apply D-043 and D-047. Reconcile
[local and hosted checks](../agents/dev-env.md#matching-local-checks-to-github-actions)
and collect [process evidence](../architecture/implementation-plan-v0.2.0.md#development-process)
on every task. Try the [integrated journey after B4](../architecture/implementation-plan-v0.2.0.md#integrated-owner-check-after-b4)
while changes to setup and sync can still inform the daily interface.

Review these decisions against the [success questions](product-spec.md).
Record later changes with their evidence and identify which decisions they replace.

### A2 feedback on ten indicators

| ID | Direction | Reason |
| --- | --- | --- |
| D-048 | Group indicators under “Events” (“Ereignisse”) and “Daily attributes” (“Tagesmerkmale”). Start with six event slots and four daily slots. Put favorites first and sync them between authorized devices at home. Let each group page independently by swipe or button when it overflows. Default to holding an indicator to record it. Offer a personal setting for a single tap or click. | Keep familiar choices in the same place across devices, distinguish repeated events from daily toggles and prevent accidental entries while browsing. |

The [A2 example](user-journeys.md#find-a-favorite-among-ten-indicators)
uses half a second followed by release and a shared recording preference.
It puts the most recently starred indicator first in each group. Check the
[one-tap acceptance criterion](https://github.com/happticde/mood-observer/issues/67)
with single tap enabled. The integrated check remains open.

### When to show the daily signal

| ID | Direction | Reason |
| --- | --- | --- |
| D-049 | Show or announce today's result only after the user submits a personal impression or explicitly skips the check for that account day. Apply this on every device, even with automatic prompts off. Recording, reopening and disabling prompts leave the choice open. | Protect the user's first impression while keeping the check voluntary. |

This clarifies D-024, D-044 and D-046. In the [A2 example](user-journeys.md#choose-where-to-offer-the-self-check),
a device can use the same day's decision once it receives it at home.
An open manual check still waits for the user's own action.

### Switching the daily prompt

| ID | Direction | Reason |
| --- | --- | --- |
| D-050 | When the user selects the current device for daily check-ins, activate it immediately. Offer today's question on save unless an answer or skip is already known. Warn that the previous device may still ask until it syncs. | The user can switch while the previous device is offline and understand why both devices might ask. |

This clarifies D-044 and D-046. Keep [D-049](#when-to-show-the-daily-signal)
in effect throughout the switch. In the [A2 example](user-journeys.md#switch-while-the-phone-is-offline)
the new device clears its notice when it learns that the previous device
has received the change.

### Comparing independent impressions

| ID | Direction | Reason |
| --- | --- | --- |
| D-051 | List today's impressions vertically, newest first by capture time. Show the time, device, personal impression and daily signal as seen at that moment together for each check-in. Keep the current signal separate. | Both impressions remain understandable when devices sync in a different order or later observations change the current signal. |

Label the saved result “Result at check-in” and keep its
[original explanation and provisional status](domain-model.md#daily-signal)
with each comparison. Apply [D-049](#when-to-show-the-daily-signal) before
showing the list.

### Pairing a phone at home

| ID | Direction | Reason |
| --- | --- | --- |
| D-052 | To [pair a phone](user-journeys.md#pair-a-phone-at-home), scan a QR code from an authorized desktop and set one local password on the phone. Keep explicit approval on the desktop. | In the [B4 trial](https://github.com/happticde/mood-observer/issues/74) the owner rejected entering an invitation, account name, account password and local password on the phone. |

This changes the phone interaction for additional enrollment only. Keep
[account sign-in and device approval](../architecture/decisions/007-device-revocation.md#who-can-change-device-access)
distinct. On 2026-12-29 the owner accepted the
[interaction example](../agents/dev-env.md#phone-pairing-prototype) and
requested integration. The [integrated exchange](../architecture/security-architecture.md#qr-pairing-in-the-home-test-instance)
uses the signed-in desktop to sponsor a single request. The phone receives
no account session and [signs in separately for sync](#signing-in-after-local-unlock).
First setup, recovery and the D-034 history boundary are unchanged.
The integrated B4 verdict is separate.

During the integrated trial the owner needed clarification about the
approval password. Use **Local password** for the password that unlocks
Mood Observer in a particular browser. Use **Account password** for
account sign-in. Both pairing methods must explicitly identify the local
password for Mood Observer on the desktop at approval and on retry.

### Signing in after local unlock

| ID | Direction | Reason |
| --- | --- | --- |
| D-053 | While the same paired browser remains locally unlocked, [sign in for sync](user-journeys.md#sign-in-for-sync-after-local-unlock) with just the account username and account password. | After the offline Android trial in [B4](https://github.com/happticde/mood-observer/issues/74), the owner wanted to avoid entering the local password twice. |

Never save either password for reuse. After a restart, manual lock or inactivity
lock, require **Local password** to unlock, even offline. Connect only to
the same account and history. Keep existing checks for first setup,
[pairing and explicit device approval](#pairing-a-phone-at-home).

### Accessibility priority

| ID | Direction | Reason |
| --- | --- | --- |
| D-054 | Put dedicated accessibility work and manual checks last in the [project backlog](roadmap.md#deferred-work). | During the B4 trial the owner found that repeated manual checks were delaying higher-priority work. |

Keep the existing automated checks and the text and symbols that explain
daily results. Further manual accessibility testing is outside B4 and
[v0.2.0 acceptance](https://github.com/happticde/mood-observer/issues/67).

### Lake design and appearance

| ID | Direction | Reason |
| --- | --- | --- |
| D-055 | Use the [lake design](../../prototype/lake-design/README.md) on desktop and Android. Keep setup and pairing separate from **Today**. Let each browser follow the system or keep its own light or dark appearance, even before unlock and offline. | The owner [stopped the fifth candidate trial](https://github.com/happticde/mood-observer/issues/67#issuecomment-8261652963) and wanted daily use to focus on recording a break and understanding the day. |

On 2027-01-01 UTC the owner chose the [revised example](https://github.com/happticde/mood-observer/issues/122)
for v0.2.0. Keep the A2 interactions, including [hold by default](#a2-feedback-on-ten-indicators)
and the [hidden signal](#when-to-show-the-daily-signal). The example shows
the optional single tap and simulates accounts and sync. Repeat the
[appearance journey](user-journeys.md#change-appearance-on-one-device)
and both daily journeys on the integrated app for a separate [owner verdict](https://github.com/happticde/mood-observer/issues/67).
