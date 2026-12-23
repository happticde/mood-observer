# Architecture proposal for first daily use

Use the [v0.1.0 implementation plan](implementation-plan.md) to review
the first account isolation task and the evidence required for encrypted sync.
The [security architecture](security-architecture.md) applies the accepted
[D-029 through D-041](../product/product-decisions.md#clarification-after-product-validation).
The [prototype protocol](security-protocol.md) remains a proposal.
[Initial interoperability evidence](security-experiment.md) covers a
static test shell, ASP.NET Core and an independent OpenSSL peer.
The [device trust experiment](device-trust-experiment.md) covers initial
setup, limited pairing, recovery and signed conflicts with independently
generated keys.
The [protection review](protection-review.md) compares published vectors,
local unlock costs and observed session traffic against the proposal.

## Client strategy

| Architecture decision record | State |
| --- | --- |
| [ADR-001 · Web and mobile clients](decisions/001-clients.md) | Accepted |
| [ADR-002 · Server database](decisions/002-server-database.md) | Accepted |
| [ADR-003 · Backend framework](decisions/003-backend-framework.md) | Accepted |
| [ADR-004 · Account sign-in](decisions/004-account-sign-in.md) | Accepted |
| [ADR-005 · Instance setup and registration](decisions/005-instance-registration.md) | Accepted |
| [ADR-006 · Local sign-in and account recovery](decisions/006-local-account-recovery.md) | Accepted |
| [ADR-007 · Device access and revocation](decisions/007-device-revocation.md) | Accepted |
| [ADR-008 · Device identity and content recovery](decisions/008-device-identity-and-recovery.md) | Accepted |

The [technology comparison](technology-options.md) explains the alternatives.
Browser sessions, device enrollment protocols, content encryption and the boundary between
shared and native code remain open. The [browser session review](security-architecture.md#browser-session-review)
describes the local sign-in implementation. The [authenticated checks](../agents/dev-env.md#browser-sessions)
repeat pooled isolation and worker retries with synthetic accounts.

| Stage | Goal | Evidence |
| --- | --- | --- |
| First daily use | Deliver a responsive Progressive Web App (PWA). The complete workflow must run in a desktop browser without installation. On Android, [installation](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) is optional. | Verify offline restart, protected unlocking and both first-use journeys before handling personal data. |
| Additional mobile app | Target Android first and preserve a path to other mobile platforms. Support [home screen widgets](https://developer.android.com/develop/ui/views/appwidgets/overview), quick actions and interactive notifications. | Compare the effort to record a break with the web baseline. Check correction, offline delivery and account isolation for every entry point. |

### One recording flow

The proposed design routes the app screen, widgets, shortcuts and notification
actions through the same recording rules. Keep these rules independent of the
interface, platform storage, unlocking and network access. Select technologies
that let a mobile action record locally without first loading the dashboard.

Each intentional action creates an event identity that survives retries. A
replayed notification action must not create another break. Two deliberate
widget taps still count twice. Preserve the difference between repeatable
events and [daily selections](../product/domain-model.md).

Bind each shortcut to the account and indicator that created it. If the
account changes or the indicator disappears, reject stale actions. Confirm
only after a successful local save. Avoid exposing a signal or check-in in
the confirmation.

For the [capture comparison](../product/product-spec.md#first-daily-use), start
on the unlocked phone's home screen with the app closed. Count taps, unlock
prompts and time until a break is saved locally, both online and offline.
Keep this manual comparison separate from the five-second in-app target.

### Mobile quick actions and device lock

Follow [D-028](../product/product-decisions.md#clarification-after-product-validation)
for the additional mobile app. The default allows configured actions once
the phone is unlocked, even if the app remains locked. A lock-screen grant
allows only the selected recording action. Reading history, viewing results
and changing permissions remain separate operations.

The following safeguards are proposed for [F-021](../product/user-journeys.md#choose-lock-screen-actions).

- Scope each grant to the account, device and action. Check the current grant
  when the action runs, including offline. Invalidate stale shortcuts and
  notification actions after revocation, sign-out or a change of account.
- Preview what will be visible before enabling an action. Explain that
  anyone holding the locked phone could trigger it. Use a neutral confirmation.
- Keep the encrypted save requirement. If protected recording is unavailable
  while locked, require unlocking before writing. Android can still require
  authentication for [notification actions](https://developer.android.com/reference/android/app/Notification.Action.Builder#setAuthenticationRequired(boolean)).
- Consider making locked daily selections add-only. Repeating a selection
  would leave it active until the user unlocks to remove it. This proposed
  exception to the usual toggle needs product confirmation. Repeatable events
  would continue counting each intentional tap.

## What must work when the server is unavailable?

On an enrolled phone or desktop browser, a user can record a break, undo it, view
the reason for today's signal and optionally compare it with a self-check.
The device can do all of this with its local records
[without periodic server checks](decisions/007-device-revocation.md#what-revocation-protects).
The interface shows when changes are pending or the other device may
have newer observations.
First enrollment, recovery from the server and cross-device updates require
connectivity. A fully standalone installation remains a separate future option.

For the web client, test a previously prepared [offline interface](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Offline_and_background_operation)
and a separate encrypted queue. Keep plaintext content, credentials, recovery
material and usable decryption keys out of browser storage. Demonstrate how a
user unlocks the client offline after closing the browser before accepting the
design. An unlocked tab alone does not meet the restart requirement.

[Browser storage can be evicted](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).
Check persistence availability, distinguish pending edits from confirmed sync
and explain the risk of losing pending edits when site data is cleared. Retry
while open and on the next launch. Treat [background synchronization](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API)
as an optimization because browser support varies.

## Proposed boundaries

Start with one installable server and a data store per instance. Keep account
access and synchronization in separate modules within that server. This keeps
self-hosting simple and gives each module a specific responsibility.

| Component | Responsibility | Data it needs |
| --- | --- | --- |
| Phone and desktop browser | Capture, correct, explain and compare observations. Apply the same versioned [daily rules](../product/domain-model.md) on both devices. | Personal content while unlocked |
| Local storage and sync queue | Save edits durably before confirming them. Resume interrupted sync after restart. | Protected local records and pending edits, isolated by account |
| Account and device module | Authenticate accounts, track authorized sessions and reject revoked devices. | Account and device identifiers, session and authorization state |
| Sync module and server store | Authorize each read and write, relay encrypted changes and track delivery. | Encrypted records, opaque identifiers and sync positions |

Keep the daily rules independent of the interface, network and storage.
Use identical test examples on each platform even if implementations differ.
Avoid a separate analytics service for the first two releases.

## One offline break, two devices

1. A tap creates a distinct event. Save the observation and pending change
   together on the phone. If the save fails, show a retry action.
2. Recalculate locally. A previously recorded red indicator still determines
   the signal. The optional self-check can hide the result without blocking
   the tap. A comparison already seen retains its original result.
3. On reconnect, [validate available key changes](decisions/007-device-revocation.md#reconnecting-after-a-key-change)
   and re-encrypt pending edits locally after rotation. Upload over an
   authenticated connection while the desktop is offline. The server checks
   account and device permissions. Retrying the same change
   after a lost acknowledgment must leave one event. A second tap has a
   different identity, even if both taps occurred in the same minute.
4. Later, with the phone offline, the desktop browser validates and applies
   the change, then recomputes its view.
   Undo targets the individual event. Replaying a prior delivery must never
   restore an undone break.

During an [unresolved device conflict](decisions/007-device-revocation.md#conflicting-device-changes),
the client pauses uploads and new device approvals. Users can review the
[security log](decisions/007-device-revocation.md#personal-security-log)
and keep working locally.

Keep the [assigned day](../product/domain-model.md#calendar-days-and-corrections)
when the account zone changes during offline use. Show a provisional result
while eligible entries arrive. Verify [concurrent edits and deletion](security-architecture.md#calendar-and-write-authority)
before trusting the result across devices.

## Who can read the content?

[D-018 and D-019](../product/product-decisions.md) require end-to-end encryption
and recovery controlled by the user. Neither sign-in nor
[account recovery](decisions/006-local-account-recovery.md) alone authorizes
decryption. Each enrollment has an [independent cryptographic identity](decisions/008-device-identity-and-recovery.md).
The first device gets full history after setup and recovery verification.
[Additional devices](decisions/007-device-revocation.md#who-can-change-device-access)
need account access plus approval from an authorized device or the user's
content recovery key. Ordinary enrollment grants the current configuration
and observations from the start of the authorization day. Earlier records
require [full history access](decisions/008-device-identity-and-recovery.md#history-access).
The server cannot grant itself this authority by changing a device record.

Assume the sync operator can read storage, inspect traffic reaching the service,
change server responses and withhold updates. Keep content and usable decryption
keys off the server, including backups and diagnostics. Minimize metadata and
review how identifiers, request timing, sizes and network addresses could reveal
activity. An operator can disrupt availability. If the operator
[hides a revocation](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation),
a revoked device with its old key may still read new uploads from devices
that missed the change. An unlocked, compromised device or a compromised
client publisher requires separate safeguards.

### Who publishes the browser code?

An operator who can change the code running in the browser could read content
after the user unlocks it. The [Web Cryptography API security considerations](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/)
explain the risk from hostile scripts. Installing the same web app leaves
the publisher in control of [web app updates](https://web.dev/learn/pwa/update).

Propose a web client from a publisher the user trusts, with deployment access
independent of the sync operator. Let users choose their self-hosted sync
endpoint. Treat its responses as data only. Two hostnames under the same
administrator do not provide this separation. If a hosted provider would
control both deployments, resolve that trust conflict before offering the
service under D-018. A packaged phone app cannot solve it for desktop users.

## Evidence required before daily use

Use synthetic accounts and fixtures from the [user journeys](../product/user-journeys.md).
These checks are planned. They do not establish security on their own.

| Target | Check |
| --- | --- |
| v0.1.0, F-016 | Verify [PostgreSQL account isolation](decisions/002-server-database.md#acceptance-evidence-for-v010) on real migrations, direct requests, retries and background sync. Switching accounts keeps queued writes separate. |
| v0.1.0, F-017 | Review the threat model and established encryption and recovery mechanisms. Check enrollment, revocation, recovery, confirmed fresh start and loss of all recovery paths. Inspect synthetic logs, storage and backups for personal content. |
| v0.1.0, F-018 | Record offline, close and reopen the browser offline, unlock, undo and reconnect. Verify convergence without background sync or duplicates. Test refused storage and failed saves. |
| v0.2.0, F-001 to F-003 and F-015 | Run both first-use journeys in an ordinary desktop tab without installation and on Android. Test one-tap recording in under five seconds, historical indicator edits, all daily rules, skipped self-checks and preserved comparisons. |
