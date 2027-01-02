# Development and verification

Reviewing the specifications requires no running services.

Run from the repository root.

| Scope | Command or check |
| --- | --- |
| Branch and changed paths | `git status --short --branch --untracked-files=all` |
| Local changes | `git diff --check` and `git diff --cached --check` must exit successfully. Check new files after staging. |
| Task form | `ruby -ryaml -e 'YAML.safe_load(File.read(ARGV.fetch(0)))' .github/ISSUE_TEMPLATE/task.yml` checks syntax when Ruby is available. |
| Documentation | Verify relative links, heading anchors, unique decision and feature IDs, and feature dependencies. |

## Choosing checks

Start with the task's acceptance criteria. Follow the [feature dependencies](../product/feature-catalog.md)
in both directions. Check what the change relies on and which existing
journeys rely on it. Use the sections below to select fixtures. Keep every
explicit task requirement, including device checks. Expand coverage when a
shared path changes, a check fails or the impact is unclear.

| When | What to verify |
| --- | --- |
| Product issue or pull request | Exercise the affected journey end to end and run its regression tests. Include isolation, offline work, restarts, retries and background writes where affected. |
| After merge | Compare the merged tree with the reviewed change. Use the actual push run for covered integrations. Check any intervening changes and gaps. |
| Related fixes have merged | Run their shared journey on a commit containing all the fixes. Vary order and failure points across the fixes. Link the combined result from each issue. |
| Test tooling only | Exercise the changed runner or adapter, including failure, cleanup and process exit. Run the affected scenarios with real fixtures. For scheduling changes, start with the [runner tests](#diagnostic-runs). |
| Documentation only | Check links, decisions, dependencies, task form and whitespace. Walk through changed instructions against the actual commands and project fields. |
| Release candidate | Check the current milestone's prerequisites and acceptance issue before the full run. See the [v0.1.0 plan](../architecture/implementation-plan.md#release-prerequisites) for the previous release. |

For mixed changes, combine the relevant checks. Record the revision,
commands, expected and actual outcomes, failures, skips and remaining
risks in the issue. Distinguish a missing required check from a check
outside the scope of this change.

### Matching local checks to GitHub Actions

Keep one entry per check in the task's **Verification** section. Use the
same record for planning, pull request review and merge verification.

1. List the command, variant, environment and expected outcome before coding.
   Compare them with the [workflow](../../.github/workflows/fast-checks.yml)
   and the scripts it calls. Add any checks introduced while debugging or
   reviewing. Include manual and device checks.
2. For each repeatable check, use the same versioned command in GitHub
   Actions. Add missing coverage in the change. Verify the actual job,
   step and result on the current pull request and again on the merged
   commit. Link both runs and record any local result. Check flags and
   expected scenarios even when the job is green.
3. For each local-only check, explain why it stays local. Record what
   it covers, the tested revision, result or blocker, remaining risk
   and who repeats it when. For example, `--emulator` covers the paired
   connection in CI. Only `--android` exercises the physical test phone.
   Record a specific follow-up for any removable gap.

After merge, read job summaries and only the log lines needed to confirm
the checkout, variants, results or a failure. For example, when the push
run confirms both paired journeys in `--home` and `--home --emulator`,
reuse that evidence. Wait for pending jobs. Retry a failed job in isolation
when appropriate. Before running anything locally, name the uncovered
case, failure to diagnose or explicit owner request. Keep required device
checks and release acceptance separate.

Report missing, skipped, pending and failed runs separately. An explanation
for a local run cannot waive a required hosted check. Keep personal systems
and data outside CI.

### Fast checks for continuous integration

Run the [same script](../../tests/ci/check-fast.sh) as the
[read-only workflow](../../.github/workflows/fast-checks.yml) from the
repository root. Use Git, Node.js 24.24.0, Ruby with YAML, Python 3.9+
and [time zone data](#device-availability-experiment) for Berlin, Tokyo
and New York. Stage new documentation and link targets before checking.

```sh
sh tests/ci/check-fast.sh
```

The first failed command stops the run. Every run checks local inline
links and heading anchors in tracked Markdown, decision and feature IDs,
feature dependencies, task form syntax and documentation whitespace.
The remaining tests exercise client logic, models, test tooling and
release decisions with simulated services and publication.

GitHub tests the proposed merge on pull requests to `main` and the actual
commit on pushes to `main`. Record the pull request head, the checked-out
commit printed in the log and the [separate runs](../architecture/implementation-plan-v0.2.0.md#checks-before-and-after-merge).
The workflow also runs the [prototype](#daily-prototype), PostgreSQL 18
isolation, the [home test instance](#home-test-instance) and the
[update and restore rehearsal](#home-update-and-restore) in Chrome.
Alongside these checks, one job covers [registration and core
enrollment](#registration-and-core-enrollment). Two more run the
[two-device check](#desktop-and-android-together) in parallel on
separate desktop Chrome and Android emulator pairs.

### Registration and core enrollment

The `registration-and-enrollment` job uses Chrome and PostgreSQL 18.
To repeat both steps, use the [session prerequisites](#browser-sessions)
and set `package` to the [unpacked hash-wasm directory](#local-unlock)
outside the checkout. The workflow downloads only the pinned version.
The runner checks the license and bundle digests before starting enrollment.

```sh
sh tests/postgres/check-isolation.sh 18 --registration
node tests/offline/run.mjs "$package"
node tests/postgres/parallel-enrollment.mjs --focused "$package" core
node tests/postgres/parallel-enrollment.mjs --focused "$package" sync
node tests/postgres/parallel-enrollment.mjs --focused "$package" history
```

The first step checks [invitation registration](#invitation-registration).
The second runs the [offline browser check](#offline-recording-and-restart)
with simulated enrollment before the real core group. The focused runner
calls `check-isolation.sh 18 --enrollment-group "$package" core`
and requires all 27 [scenario results](../../tests/postgres/enrollment-results.mjs)
in order and a clean exit. The same step runs the eight
[alternating writer and import checks](#alternating-writers-and-confirmed-import)
and seven [calendar and delayed delivery checks](#calendar-and-delayed-delivery).
Keep the [full matrix](#parallel-enrollment) for final acceptance.

### Home test instance

Use the [fast suite tools](#fast-checks-for-continuous-integration),
[PostgreSQL 18 and .NET 10 images](#pooled-account-isolation), the local
`node:24-alpine` image, OpenSSL and Chrome. Set `CHROME_BIN` for another
Chromium browser. From the repository root run the same checks as GitHub Actions.

```sh
sh tests/postgres/check-isolation.sh 18
sh tests/postgres/check-isolation.sh 18 --home
```

The [home runner](../../tests/home/run.mjs) builds the
[test service](../../tests/home/service/Home.csproj) in Release mode and
uses two disposable databases with all migrations. The [client build](../../tests/home/build.sh)
uses the [lockfile](../../client/home/package-lock.json) and needs access
to the npm registry for installation and advisory checks. It runs
`svelte-check` and creates a [static SvelteKit page](https://svelte.dev/docs/kit/adapter-static)
in a temporary container. To check the client alone, run
`sh tests/home/build.sh > /dev/null`. The [publisher](../../tests/home/publisher.mjs)
adds the expected instance and address before calculating the integrity
hash for the [offline worker](../../client/shell.js).

The [desktop runner](../../tests/home/run.mjs) first checks that the HTTP
connection rehearsal exposes only the probe. It then pins a short-lived test
certificate on two HTTPS loopback origins. The [test host](../../tests/home/service/Program.cs)
allows the probe, registration, session lookup, sign-in, activation and
the routes needed for comparison, membership checks and delivery.
Sync reads the authenticated device list to skip blocked recipients.
The test host rejects unauthenticated reads and exposes no device changes.
The test host uses the [same service sources](../../tests/postgres/SessionService.props)
as the session fixture. The [build](../../tests/home/build.sh) checks the
[pinned Argon2id bundle and license](../../tests/devices/argon.mjs) in
Docker. It includes the [test encryption adapter](../../tests/interop/web/hpke.mjs)
in the cached page. Use only disposable profiles and synthetic data.

The [first browser check](../../tests/home/enrollment.mjs) follows the
[accepted setup journey](../product/user-journeys.md#set-up-the-first-browser).
Start with **Set up first device** or **Connect this phone**. Only the
[first device](../../client/home/src/routes/FirstSetup.svelte) needs the
four invitation, document, verification and activation steps. The test
reads the downloaded document in a temporary directory and checks both
groups on and offline. Cancel during verification. The old answers
must fail against the next copy. No journal, pending count or recording
control is available. The [core browser check](../../tests/postgres/sessions/first-device.mjs)
also attempts an actual break before activation. Expect rejection with
no record or pending edit.

Restart with both hosts stopped. Even the right local password cannot
open a pending setup. Choose **Setup & devices**, then **Resume first
device setup**. At home, try signing in first after a lost reply. Use the
same invitation if registration is still needed. Expect one account and
one grant. Interrupt the first read after activation. Expect a return to
local unlock and successful offline access without reloading. Repeat on
a fresh profile with an inactivity lock between the final vault write
and transaction completion. The account must remain selectable. Check the first
grant, the local time zone suggestion, the chosen Tokyo zone in both
the pending and activated vault, an encrypted break in that zone and the
unchanged queue of another account. Check keyboard activation, accessible
names and alerts. Inspect answers, storage, requests and logs in memory.
The runner removes the profiles and downloaded documents on exit.

The [reopening check](../../tests/home/reopen.mjs) continues with the same
two accounts. Expire the server session before saving and exit Chrome.
Restart once with the network disabled and once with the network available
but both hosts stopped. Expect a locked screen without records or counts.
Select the local account and use its local password. Expect **Today**
without setup steps or visible connection details. Check the original
day, capture time and pending status against the protected record. Reject
a wrong local password and a substituted record. Switch accounts, then try
an incorrect account password through setup. Compare both encrypted queues
after each attempt.

Simulate a refused persistence request, a transaction abort, a full store,
a lock during a write and suspension during unlock. Only a completed
write can add a break. Interrupt the following list read, unlock again
and find that break once. Keep the warning that clearing site data can
erase pending edits.
The [offline driver](#offline-recording-and-restart) also covers a worker,
multiple tabs and eviction with simulated enrollment.

The [connection check](../../tests/home/browser.mjs) uses a separate
profile. Expand **Home connection** below the test notice to see the
address, expected instance and retry control. Expect a cold restart, rejection of the second database's
identity and two successful retries after restoring the original service.
The separate isolation check covers the shared database fixture.
The owner [deferred manual accessibility checks](../product/product-decisions.md#accessibility-priority)
beyond the pilot.

### Lake appearance

The [reviewed example](../../prototype/lake-design/README.md) defines
the shared layout and colors. The fast suite reproduces all six pages.
The [home test instance](#home-test-instance) runs the separate
[integrated checks](../../tests/home/appearance.mjs) in Chrome. Use
`sh tests/postgres/check-isolation.sh 18 --home` for both setup and Today.
The fixture checks 84 views. For local comparison, save the 72 views
that omit codes and identifiers to a fresh directory outside the checkout.

```sh
preview=$(mktemp -d)
MOOD_LAKE_PREVIEWS="$preview" sh tests/postgres/check-isolation.sh 18 --home
echo "$preview"
```

Compare 1280 × 890, 390 × 844 and 320 × 640 in light and dark. Check
the centered layout, title, controls, dialog focus, colors and the painted
sun or moon. The [setup check](../../tests/home/setup-appearance.mjs)
keeps an invalid draft through live system, mouse and touch changes.
Abort a preference transaction after its write succeeds. The previous
choice must survive and the new one must still work for this visit.
Check rapid switches and the first frames of a dark offline reload.
Delay the read. Waiting must restore Dark. Continuing with System must
keep System for this visit even when the previous choice arrives later.
Only the explicit light or dark choice belongs in the separate
`mood-observer-appearance` IndexedDB database. System removes that choice.
Web storage and cookies stay free of appearance data.

The [daily prompt check](../../tests/home/daily-prompt.mjs) opens offline
with ten indicators and records the favorite **Short break** twice. Compare
the three-column event grid and two-column daily grid with the lake example.
The question and history belong on the right on desktop. On phones the
question precedes capture and history follows it. At every size, check
that the first break, all three answers and skip accept input without
scrolling. Keep the question open, the signal hidden and the same two
edits pending across appearance changes. Reopen
locked and sync both devices. The desktop stays light and the phone
stays dark, including after Android force-stops Chrome. Both the
simulated phone and the Android check-ins job
exercise separate choices. The fixed viewport checks use desktop Chrome.
Keep the physical phone and owner verdict for [R1](https://github.com/happticde/mood-observer/issues/67).

Compare fourteen states in each size and palette. Start with `welcome`
(two device choices), `setup` (blank invitation) and `unlock` (no
account selected, offline). The fixture checks that the fields are
empty before capturing these views. Use interaction checks for the
remaining setup steps. Keep credentials and recovery material out of
previews.

In the [pairing and sync check](../../tests/home/home-sync.mjs), compare
`invite` (desktop options), `phone` (blank local password) and `sign-in`
(blank account fields). Each step replaces Today. Check `scan` and
`approval` in memory only. Sample the painted QR code's three finder
patterns and four-module white border. Verify the matched label and
access boundary separately. Opening the link simulates a scan. Keep
camera recognition for the physical trial.

Continue with `today` (the unanswered question).
In `answered` and `skipped`, one
**Overload** and three **Short break** entries give the same red signal.
Only the answer adds a green impression. In `comparisons`, the newer
desktop check-in appears above the phone's earlier provisional green
result. **Reason at check-in** expands each saved explanation separately.
The [paired checks](../../tests/home/daily-signal.mjs) open each reason
and check the deciding names again after a correction and offline restart.

The [home sync check](#home-sync-with-the-desktop-closed) captures
`pending` after offline reopening and `confirmed` after two syncs.
These images include the list below the fold on phones. Compare the
header, three times, names, clock or cloud with its label and individual
undo buttons. Check that the header stays on one line. The sync control
counts all pending changes, including edits outside today's list. Open it
to check the scope of confirmation and reach the permitted actions.

### Home update and restore

Use the [home prerequisites](#home-test-instance). Follow the
[five runbook steps](home-runbook.md#backup-update-rollback-and-restore-for-d1)
with synthetic data on an isolated machine. No phone connection is needed.

```sh
node --test tests/home/restore.test.mjs tests/home/publisher.test.mjs
sh tests/postgres/check-isolation.sh 18 --home --rehearsal
```

The [focused tests](../../tests/home/restore.test.mjs) reject changed
rows, revived sessions or challenges and an incomplete rollback. They
also check that cancellation closes both browsers before profile removal. The
[browser journey](../../tests/home/rehearsal.mjs) uses two Chrome profiles
and checks the actual cached version after each restart. Only the shell
marker changes between client versions. The replacement service requires
the new test index. The interrupted copy never serves traffic.

Check for an unavailable service and an unconfirmed sync before backup.
The [snapshot](../../tests/postgres/sessions/backup.mjs) must match every
durable table in each new database. The restored instance must reject
old sessions. The dedicated loopback session host runs the
[worker retries](#authenticated-isolation-after-restore) on that same
database without exposing probe routes to the home client. Require one
upload across two syncs on each device, the original visible history
and the other account's unchanged encrypted draft after a cold restart.
GitHub runs both commands in fast-checks on pull requests and main pushes.

### QR pairing

The [home sync check](#home-sync-with-the-desktop-closed) exercises
[D-052](../product/product-decisions.md#pairing-a-phone-at-home) with real
local keys, [device approval](../architecture/security-architecture.md#qr-pairing-in-the-home-test-instance)
and a disposable home service. Keep the desktop signed in and unlocked.

1. Open the sync control in the header. Choose **Pair a phone**, sign in
   and choose **Show QR code**.
   The [client](../../client/home/src/routes/QrPairing.svelte) renders the
   link locally. Open it with the test phone's camera. The automated
   check opens the same link directly. Test camera recognition separately.
2. Set one local password on the phone. Expect **Waiting for approval**.
   On the desktop compare the two labels, review the target, date and
   settings, and decline any mismatch. The phone cannot distinguish a
   decline from a broken connection. Check the desktop before retrying.
   Approve with **Local password for
   Mood Observer on this desktop**.
3. Expect the phone to verify its settings automatically. Confirm limited
   access from today and the option to record a short break before signing
   in for sync. A closed or expired invitation cannot approve a phone.
   After a decline, open a fresh code and reuse the local password.
   If approval may have committed, select the local account on the
   unlock screen. Open **Setup & devices** and choose **Resume pairing**.

The desktop tests also cover invalid links, a different history digest,
a second scan, an expired desktop session and cancellation after a lost
offer reply. A missing grant in the membership evidence must block
activation. After a lost activation reply, retry directly or reopen
the phone and resume an approved pairing after the QR deadline. Expect
**Verify your settings** without another comparison.
The desktop must reject the phone's distinct local password at
approval. Keep the existing automated checks for keyboard input and accessible names.

### Home phone pairing

The [pairing check](../../tests/home/phone-pairing.mjs) runs with
`--home` in two disposable desktop profiles and in the
[two-device rehearsal](#desktop-and-android-together). It uses the real
session and [pairing controller](../../client/pairing.ts). The test
desktop reads its synthetic setup document in memory. The separate
first browser check verifies the file download.

1. Save one break just before Berlin midnight and another at midnight.
   Open the sync control and choose **Pair a phone**. Sign in on the
   desktop and choose **Pair without a camera**.
   On the phone choose **Connect this phone**, then **Pair without a
   camera**. Enter the eight-character desktop invitation, the same
   account credentials and a separate local password.
2. Choose **Find phone request** on the desktop and **Show comparison**
   on the phone. Check the target and all eight groups. Stop on any
   mismatch. Confirm first on the phone, then on the desktop. Review
   the shared settings, first day and account time zone. **Decline and
   lock** stops locally. An unapproved request can resume until expiry.
   Confirm with **Local password for
   Mood Observer on this desktop**. A prompt preference has no effect on access.
3. Check for settings on the phone. Expect limited access from today,
   an empty list and a missing-history notice. Save one pending break.
   Open sync on each device. Send eligible history from the desktop and
   check for it on the phone.
   Repeat. After a cold offline restart, unlock locally. Only the midnight
   break and the pending phone break appear. The phone never uploads in
   this check. The [home sync check](#home-sync-with-the-desktop-closed)
   starts with a fresh pairing.

The [temporary comparison service](../../tests/home/service/Comparison.cs)
routes public messages by account. Entries expire after ten minutes.
The invitation locates the exchange. Each screen calculates the comparison
independently. The existing grant and signed configuration survive the
loss of these messages. The test account chooses Berlin during setup.
It uses the default Short break until the user adds a [personal indicator](#personal-indicators).

The desktop variant also uses a different phone time zone. Reject a
foreign sign-in, a different history for the same account, the phone's
distinct local password at desktop approval and approval after five
minutes of inactivity.
Interrupt the offer, answer and approval before dispatch. Retry the
same offer without switching to QR. Replace an expired request with a
new comparison. Lose the approval reply after commit and resume from
the local account. Check the pending count after interrupted delivery.
Verify a single limited approval and the unchanged
encrypted queue of another account after restart.

### Home sync with the desktop closed

The [same journey](../../tests/home/home-sync.mjs) runs with two desktop
Chrome profiles in `--home` and with [Android](#desktop-and-android-together).
Use fresh synthetic accounts for each network condition. Keep a pending
break for a different account in the phone profile throughout the test.

1. Enroll the desktop and [pair a limited phone by QR](#qr-pairing).
   Check two empty lists. Close both browsers and
   expire this account's server sessions.
2. Open the phone without a network. In the second run, leave the browser
   online and block only the home service. An uncached request to the
   local publisher must fail offline and succeed with just the service
   blocked. Neither run contacts an external site. Unlock locally. Save three short
   breaks at 00:00, 00:15 and 00:45 on the simulated Berlin day.
   Close Chrome fully, restart offline
   and check that the locked screen hides the list and count. Unlock
   locally to see all three **Pending sync** rows on the original day.
3. Restore the route. Open the sync control and choose **Sign in to sync**. Expect only **Account
   username** and **Account password**. In the desktop fixture, choose
   **Back to Today** before submission. Expect the same three pending
   entries and no login. Return to the blank form and choose **Stop and
   lock** while a successful reply is held. Release it and require local
   unlock. Compare both queues. Reject a wrong password and a valid
   login to the other account. Both accounts stay protected. Retry without
   entering **Local password** again.
   Sign in to the correct account and choose **Sync now**. Withhold the
   first successful upload reply. In one run lock during the wait and
   reopen locally. In the other, lose the reply immediately. Verify one
   committed revision and three pending edits before retrying twice.
4. Expect **On home server** on all three rows and zero pending. Quit the phone before
   reopening the desktop. Unlock and sign in. Expire the online session.
   **Sign in again** must show the same two fields. Use **Sync now** twice.
   Check all three original operations, times and the Berlin day.
   Server confirmation alone cannot establish what the desktop received.
5. Undo the middle row on desktop. Expect two confirmed rows and one
   pending correction. Sync twice and close the desktop. Reopen the
   phone offline and verify all three originals before connecting.
   After two syncs, only 00:00 and 00:45 remain. A fresh profile with
   valid account credentials still has no history.

The desktop run also rejects a different history for the same account.
Check **Stop and lock** and simulate inactivity as the last sign-in response
arrives. Both must require a fresh local unlock before showing history.

The browser simulates time, connectivity and reply loss. The real
[foreground sync](../../client/sync.ts) uses the test encryption provider
and disposable service. See the [owner's B4 decision](https://github.com/happticde/mood-observer/issues/74#issuecomment-8180744604).

### Personal indicators

Run `node tests/devices/check_indicators.mjs` as part of the fast suite.
The [integrated check](../../tests/home/indicators.mjs) runs with
`sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device driver](#desktop-and-android-together). Use synthetic data only.

1. On the prior Berlin day, create a red event, record it and change its
   name and color. Pair a phone today. Expect the current yellow event
   immediately. Earlier versions and the prior observation stay on desktop.
2. In **Settings** open **Manage indicators**. Set up six **Events** and
   four **Daily attributes**. Reject a duplicate name without a write or
   a stale confirmation from the previous save. Sync. Record a green
   Short break on the phone and sync it. Record another offline. In
   **Settings** choose **Edit favorites** and star an event. The tiles
   stay in place until **Done**, even if you reopen the same controls.
3. On desktop change Short break to a red daily attribute and star it.
   The daily group gains a second page. Paging it leaves events in place.
   The disconnected phone still shows two green events, one pending.
4. Sync both devices. Both favorites come first in their groups. Record a
   red daily selection. Remove the event star on desktop. After repeated
   sync and a cold offline restart, both devices show the two original
   green events and the red selection. Only the daily star remains.
   Compare the other account's encrypted pending setting throughout.

Desktop Chrome also checks seven events and five daily choices together
at 320 pixels. Swipe and page each group independently, then star two
long names that differ only at the end. Verify both names in the new
order. Scrolling with the mouse held down must cancel a ready hold.
In both drivers, lock with an indicator draft open, then unlock a
different account. Only its choices and pending edits may appear.

### Interrupted indicator delivery

Run `node tests/devices/check_indicators.mjs`,
`node tests/devices/check_daily_signal.mjs` and
`sh tests/postgres/check-isolation.sh 18 --home`. The
[desktop scenarios](../../tests/home/interrupted-indicators.mjs) use two
disposable Chrome profiles, including a simulated touch phone. Only the
sender's test tab changes the order of its database reads. Stored bytes
and operation identifiers stay intact.

1. Pair with a green event and one-tap recording. On desktop alone change
   green to yellow and then red. Stop delivery after the summary and the
   first 16 edits. In a separate account make the same changes offline on
   the phone and lose the first committed upload reply.
2. Verify red arrived without yellow. Sync the reader twice and restart
   offline. Expect a history warning, an enabled green event and no
   **Resolve**. Record once and reopen offline to see that pending break.
3. Resume delivery twice. Both devices must show red, the same saved
   operations and all green breaks exactly once. Check the original grant,
   server count and another account's encrypted draft with zero uploads.
   The [model](../../tests/devices/check_indicators.mjs) also covers
   longer gaps, replay across the first day, recovery with withheld
   settings and explicit resolution of an imported competing edit.

For [daily selections](#compare-a-manual-check-in), start with a green
break on both profiles. On the offline phone select a red daily attribute,
deselect it and select it again. Deliver the deselection first and lose
the upload reply. Sync the desktop twice and reopen offline. The result
stays hidden until check-in. Expect provisional green in both the live
signal and **Result at check-in**, including after another offline restart.
Resume sync twice on both profiles and reopen offline. Only the second
selection remains active. Expect live red without a warning and the same
provisional green comparison on both profiles. Check all eight operations,
the phone's first day and the unrelated account's pending draft.

The models also replay overlapping deselections in every order. A daily
selection grouped with a recovered one stays read-only even when the
live selection is newer. Keep any pending live edit visible. A phone
with only the live selection can clear it without referencing the archive.

### Quick capture and undo

Run `node tests/devices/check_quick_capture.mjs` in the fast suite.
The [paired example](../../tests/home/quick-capture.mjs) runs after the
[indicator example](#personal-indicators) in both home checks. Use disposable
profiles and synthetic data only.

1. Configure a repeatable green event. In **Settings**,
   change **How to record** to **Tap or click once**. Pair the phone.
   Change back to **Hold for ½ s and release** on the phone and sync.
   A hold adds one event. A short press adds none and clears the old
   confirmation. Cancel a ready hold before release. Check that the repeat
   count changes only on save or undo. Enable single tap on desktop and
   sync both devices. A swipe, a cancelled tap and a simulated touch
   scroll save nothing. Holding Enter records just once.
2. Measure one click or touch with the app open, online and offline.
   A monotonic timer includes input dispatch and polling until a new
   row and local confirmation appear. Each must take under five seconds.
   Check for one new stored operation. Undo the timing samples.
3. Record three breaks at the same instant offline. Verify their distinct
   numbers and order. Reopen offline and sync twice at home
   with the desktop closed. Undo the middle break on desktop with the
   phone closed. Sync twice on each device. Both lists must converge to
   the original first and third visible breaks.
   Clear these examples with one tap each. The simulated phone shifts
   the viewport after scrolling to the first undo. Measure the button
   after the next paint and verify the intended entry disappears.
4. Record seven offline breaks. Give two the same capture instant.
   Simulate a full store on capture and abort an undo. Check that neither
   leaves a partial edit or success message. Select two daily attributes.
   Undo one specific event from the pair. Check both daily toggles.
5. After a cold offline restart, expect six breaks and twelve pending
   edits (seven events, one undo and four daily changes). Lose a committed
   reply and sync twice. Compare the six original identifiers, times and
   confirmation labels on both ordinary lists. The other account's pending
   draft must stay unchanged.

The desktop fixture also checks a numbered indicator name alongside
two repeated breaks in the same minute. It dispatches mouse and touch input in two Chrome profiles.
It uses a 320-pixel phone layout, checks a rejected preference change and
undoes the fourth event. Android undoes the third at the same timestamp.
The [two-device check](#desktop-and-android-together) runs the touch sequence
on Android. Report emulator and physical timings separately. The driver
controls the network and the capture clock. It does not time human gestures.

For the [manual baseline](../architecture/overview.md#one-recording-flow),
use an authorized physical test profile with one-tap recording configured.
Close the app. Start on the unlocked phone's home screen. Open the prepared
test site, unlock locally and record once. Stop at local confirmation.
Record elapsed time, taps and unlock prompts separately online and offline.
Exclude this baseline from the open-app threshold. Repeat the open-app
check with the [unanswered daily prompt](#offer-the-daily-check-in).

### Correct an assigned day

Run the [paired example](../../tests/home/day-correction.mjs) in
`sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device check](#desktop-and-android-together). Keep the real approval
day and vary only the capture instant. Use 01:00 UTC on the first permitted
day and the following day. Berlin and New York put these instants on
different dates in both summer and winter.

1. Select Tokyo during setup. Before pairing, define a red event at
   01:00 UTC, switch to New York and change it to green on the prior day.
   Return to Tokyo and pair. Check the zone and first day. Switch to
   Berlin and sync. Only the red definition arrives in history. The
   current green button must stay enabled through sync and offline restart.
   Disconnect the desktop. Choosing dark mode leaves zero changes pending.
   Change only the account zone to New York. Expect one pending change
   in the header and Home sync, with no pending entry. Sync the phone.
   It still shows Berlin.
2. Restart both browsers offline. Unlock the desktop, sign in at home
   and lose the first successful reply to the calendar summary. Check
   for one pending change at each step. Retry twice. Expect zero pending
   after the home server confirms the summary. The phone still shows
   Berlin before its own sync. Record three breaks on the phone offline,
   two at the same instant. Reconnect.
   Both lists must retain the Berlin dates. A fourth break uses New York.
   Open **All days & details** to inspect assigned dates, original meanings
   and possible moves. Reject a new capture before the grant and a move across its boundary.
   Check the pending work. Abort a permitted correction and check it again.
3. Move one of the identical taps offline. Restart offline, lose the
   committed upload reply and retry twice. Verify the exact entries,
   assigned days, original instants and states in both lists.
4. On desktop move the boundary event to the prior day. Repeat the
   interruption. The phone must lose the event without receiving the
   hidden revision. Return to Berlin. Use **Send eligible history** and
   lose the batch reply after the server confirms the calendar summary.
   The delivery needs a retry, but the zone stays confirmed.
   Sync again and check the original capture date
   separately from the assigned day. Move both events back offline. Restart
   both browsers offline and lose each upload reply in turn. The returning
   boundary event shows the permitted day without its old timestamp. Check
   another account's encrypted draft and server count throughout.
5. After the signal checks, change from Berlin to New York at 01:00 UTC
   on the first permitted day. Record on desktop. Expect two pending
   changes and one new pending entry. Change the event color, favorite
   and recording preference. The phone must receive the
   new settings without the earlier observation. Restart both browsers
   offline. On an eligible day edit the color again on desktop and sync
   twice. One tap on the phone must use the new color without a conflict.
   The previous green break must still be green.

The desktop simulation uses a 320-pixel phone in Honolulu and moves the
second equal-time tap. Android uses its own screen and moves the first.

See the [model checks](../../tests/devices/check_offline.mjs) for both
denied directions and [calendar delivery](#calendar-and-delayed-delivery)
for stale edits, missing copies and rotation.

### Explain the daily signal

Run `node tests/devices/check_daily_signal.mjs` in the fast suite.
The [daily example](../../tests/home/daily-signal.mjs) and the
[two-day correction](../../tests/home/day-correction.mjs) run in
`sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device check](#desktop-and-android-together). Use synthetic data only.

1. Record a red event before pairing. Record a green break on the
   disconnected phone. Close both browsers. Reopen the phone offline. Interrupt
   **Skip for today**. Check the encrypted queue, visible text and
   accessible announcements. The result must stay hidden.
2. Undo the break and skip successfully. Expect **? Unknown** with a
   provisional label. Record seven green breaks. Expect **● Green**.
   Select a yellow daily attribute. Expect **▲ Yellow**. Cross midnight
   in the open tab. Both the choice to reveal the result and the daily
   selection reset. Return to the original day and check both again.
3. Add a red event and a red daily attribute. Expect **◆ Red** naming
   both. Deselect and undo back to yellow, then deselect back to green.
   Reopen offline. Empty the phone queue before the desktop returns.
   Green stays provisional until the missing red arrives. Sync twice.
   Both devices must explain red, with eight active entries. Lock and
   check the second account's unchanged pending draft and hidden result.
4. In the correction example, skip on the red day. Give a yellow
   impression on the green day. Move the only red event offline.
   Verify green on the source day and red on the destination. Sync twice,
   move back and repeat delivery. Compare both days on both devices.
   The yellow impression, original green result and explanation must
   survive both moves. A stale skip crossing midnight must fail.

The browser checks inspect Chrome's accessibility tree and live regions.
They do not measure spoken output. [D-049](../product/product-decisions.md#when-to-show-the-daily-signal)
applies to provisional and unknown results too. The explicit skip is
an encrypted edit for the account day. It adds no observation or impression.
The [model](../../tests/devices/check_daily_signal.mjs) also covers a
withdrawal, an empty source day, concurrent meanings and recovery. A
recovered skip cannot reveal the result if its author's grant is unverifiable.

### Compare a manual check-in

Use the same [model and paired runs](#explain-the-daily-signal) for
[F-015](../product/user-journeys.md#notice-a-difference-before-it-becomes-routine).
Use **Check in** on either device with automatic prompting off.

1. Enable one tap, open the question on the offline phone and record a break.
   Expect one pending event within five seconds. The question stays open.
   No answer, comparison or live announcement of a result appears.
   Reopen offline. Skip explicitly and verify that no impression was added.
2. With the phone still missing the desktop's red entry, open **Check in**
   again. Give a yellow impression. Verify **Result at check-in** with
   provisional green, the original reason, time and device. Restart offline.
   On the desktop open the question before signing in. Sync the phone and
   desktop. The manual question stays open. **Close** reveals the received
   decision without writing a second one. Repeat just across midnight
   before the timer refreshes. Yesterday's result must not appear. After
   replay and offline restart both devices show live red and the same
   earlier comparison on the original day.
3. On a new day, record red on desktop with the question open. Interrupt
   a green answer and compare the encrypted queue. Submit two choices at
   once. Only the first saves. Check the red explanation. Undo the red
   entry. Only the live result becomes unknown.
   On the phone reject a stale answer across midnight. Answer with no
   entries, then record a break. Only the live result turns green.
   Sync and verify each comparison on its peer without a skip on either
   day. Reopen offline. Lock and verify the unrelated account's draft.

The answer and original explanation share one encrypted edit. They never
count as observations. Long lists of determining names show a count for
the remaining names to fit the [local record](../../client/vault.ts).
The [daily model](../../tests/devices/check_daily_signal.mjs) checks long
Unicode and escaped labels, malformed answers, replay, recovery and the
first permitted day. See [D-051](../product/product-decisions.md#comparing-independent-impressions).

### Compare two independent check-ins

The [paired checks](../../tests/home/daily-signal.mjs) repeat the
[accepted example](../product/user-journeys.md#compare-two-impressions-after-sync)
with `sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device check](#desktop-and-android-together). Use a new pair for
each sync order.

1. Save a desktop check-in for the day before phone approval. Pair the
   phone, then disconnect both browsers. Record a green pause on the
   phone and answer yellow. Within the same minute, record red on desktop
   and answer green. Each browser shows its own pending comparison.
2. With the other browser closed, lose the first writer's check-in
   confirmation after commit. Reopen offline. The answer stays pending.
   Retry and alternate browsers twice. Both show live red above two
   confirmed comparisons. The later desktop answer comes first. Check
   each time, device, impression, **Result at check-in** and explanation.
   Only the phone's original green result is provisional.
3. Undo red on desktop offline, sync twice on each device and reopen
   offline. Expect one green pause and both original comparisons. The
   next day starts empty. The phone must never receive the earlier
   desktop check-in. The other account keeps its pending break and a
   separate day's skip. Unlock it to check both days.

The [daily model](../../tests/devices/check_daily_signal.mjs) also
reverses capture order, ties timestamps, replays batches and checks
both sides of the history grant.

### Offer the daily check-in

Run `node tests/devices/check_daily_prompt.mjs` for the preference,
approval snapshot, rejected changes and replay. The [paired scenarios](../../tests/home/daily-prompt.mjs)
run in `sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device check](#desktop-and-android-together). Use synthetic accounts
and disposable profiles. Repeat with a new pair for each selection.

1. Create six events on desktop with **Short break** last. Add four
   daily attributes, star **Short break** and enable one tap. Pair the
   phone. In **Settings**, set **Daily check-in on**
   to **Phone** or **Desktop**. Sync both twice. Only the selected browser
   asks. Record once and leave the question unanswered. Reopen offline
   before account midnight. Both browsers offer manual access and hide
   the signal. Passing midnight alone does not interrupt recording.
2. Unlock offline on the new account day. Check the question, three
   answers, skip and first break in the viewport. On both layouts
   **Short break** must appear first with no count from yesterday.
   Use the [capture timer](#quick-capture-and-undo)
   without scrolling, once online and once offline. Each input must save
   one break in under five seconds and leave the question open.
3. Answer yellow. Reopen offline and verify the original green result.
   The disconnected peer stays quiet. Open **Check in** there and sync.
   The manual question stays open. Choose **Close** and check one comparison
   on both devices. On another day skip, reopen and sync. Expect an
   unknown signal with no impression. On a fresh day, skip on the peer.
   Sync closes the automatic question and shows the same unknown result.
4. On a fresh day disable the prompt from the peer during a manual check.
   After sync only the manual question remains. For the phone selection,
   simulate a desktop calendar before phone approval. The phone receives
   the new preference without the earlier break. Both devices stay quiet
   on the following day. Check manual access and the unrelated account's
   unchanged preference and pending draft.

Desktop Chrome also simulates a failed setting write and an interrupted
local marker. Check storage before and after each failure. The next
unlock can retry the interrupted offer. On two more days, record the
[same four events](#lake-appearance) offline before answering. Reopen
unanswered and give a green impression manually on one day. Skip on the
other. Reopen both offline to check the red result without a new prompt.
Separate the 320-pixel layout,
Android emulator and physical phone results.

### Switch the daily prompt device

Run `node tests/devices/check_daily_prompt.mjs` for the selection, exact
receipt and replay. Run both [switches](../../tests/home/prompt-handover.mjs)
with `sh tests/postgres/check-isolation.sh 18 --home` and the
[two-device check](#desktop-and-android-together). Use a new synthetic
pair per direction and keep an unrelated draft on the phone.

1. Sync the old choice, disconnect that browser and start a new account
   day. Choose the current device. Check the named warning, question
   and first break without scrolling. Check the warning in Settings and
   again after closing the dialog. While this choice is still local,
   the notice asks you to sync here first. Time one action online and offline.
   The signal stays hidden in the page and announcements.
2. Sync twice and reopen offline. The notice stays until the previous
   browser receives the change and this browser syncs again. The old
   browser may still ask before reconnecting. Lose the reply to its
   confirmation and retry. Expect just one new server row. Check a
   reversal before confirmation, a known skip and an open manual check.
3. On the next day only the new browser asks. Answer the prompt there
   and check in manually on the other browser while offline. Sync
   twice in each order across the two runs. Undo red and reopen. Both
   original comparisons stay intact while the live result turns green.
4. Switch away and back with an answer already recorded. Let the old
   browser sync first. Its receipt for the intermediate choice cannot
   clear the new notice. Disable and sync. Check both browsers
   the next day, manual access, the fixed history boundary and the
   other account's unchanged preference and encrypted draft.

The receiving browser queues one encrypted confirmation for the winning
selection during regular sync. It uses that selection's day and calendar.
Only a matching operation and enrollment clear the notice. The relay's
upload reply alone cannot confirm receipt. Use the same build on both
browsers. Older builds do not understand these new setting records.

### Desktop shutdown

Run these checks without a phone. Use Python 3.9+, Node.js 24.24.0 and
desktop Chrome. Set `CHROME_BIN` outside the standard macOS location.

```sh
node --test tests/home/desktop.test.mjs
python3 -B -m unittest discover -s tests/home -p 'test_host.py'
python3 -B tests/home/check_desktop.py
```

The [desktop probe](../../tests/home/check-desktop.mjs) uses the paired
driver's bridge with a local Node process, a loopback page and a temporary
profile. Close the test tab before ending the first visit. The driver
must close Chrome through the browser connection for that launch,
confirm exit, reopen the same profile and read the synthetic marker.
Expect two clean exits and profile removal. The fast suite includes the
first two commands. The home fixture step runs the Chrome probe.

The [driver tests](../../tests/home/desktop.test.mjs) simulate a lost
reply, disconnection and concurrent failures. The [host tests](../../tests/home/test_host.py)
simulate an exit timeout, a nonzero status and forced termination.
Keep the first failure alongside any shutdown errors. A missing
`Browser.close` reply fails the visit even if Chrome exits successfully.
Termination during cleanup cannot count as a clean restart.

### Desktop and Android together

Run from the repository root with Docker running, Python 3.9 or later
(standard library only), desktop Chrome and Android Debug Bridge (`adb`).
The automated check enrolls the desktop and pairs Android. The
[manual rehearsal](home-runbook.md#manual-rehearsal) checks connectivity only.
Have `node:24-alpine`, `postgres:18-alpine` and
`mcr.microsoft.com/dotnet/sdk:10.0-noble` available locally. The [build](../../tests/home/build.sh)
needs access to the npm registry. Both the build and the two-device
driver run Node.js inside Docker. This command needs no host Node.js,
npm, ChatGPT installation or Docker host networking.

Connect one authorized physical test phone by USB. Enable
[USB debugging](https://developer.android.com/tools/adb) and authorize
this computer. Finish Chrome setup in a dedicated test profile and close
other tabs. The test stops Chrome completely. Keep the phone unlocked
and connected through cleanup. Disconnect other devices and stop emulators.

```sh
ADB="$HOME/Downloads/platform-tools/adb" sh tests/postgres/check-isolation.sh 18 --home --android
```

Set `ADB` to the executable or omit the assignment if `adb` is on `PATH`.
Set `CHROME_BIN` if Chrome is outside the standard macOS location.
The runner performs the [two-device rehearsal](home-runbook.md#check-both-devices-together)
without prompts. GitHub Actions uses `--emulator` in place of `--android`
for the same steps on GitHub-hosted Linux runners. The [emulator script](../../tests/home/emulator.sh)
uses the Android 36 Google APIs x86_64 image. It checks the Chrome
package before the [driver](../../tests/home/android.mjs) verifies the
running browser. Only the disposable emulator skips Chrome's first-run
screens automatically.

The [workflow](../../.github/workflows/fast-checks.yml) passes one group
to each emulator job. Each has its own device, desktop profile, service,
databases and cleanup. The groups run independently even if one fails.
Require both results on the same commit.

| Group | Paired checks in order |
| --- | --- |
| `capture` | Pairing, offline restart, instance replacement and recovery, both home sync network conditions, indicators, quick capture and undo, day correction, daily signal, manual check-in and independent answers with desktop syncing first |
| `check-ins` | Independent answers with the phone syncing first, both daily prompt selections and both offline handover directions |

Keep pairing and both home sync cases together. Pairing stops the page
publisher and home sync restarts it. The second group starts with a fresh
publisher and enrolls its own pairs. The unqualified `--emulator` and
`--android` commands still run the full sequence. Only `--emulator`
accepts a group argument. Never split a physical phone run.

Check the matrix against the [original ordered inventory](../../tests/home/together.test.mjs)
and verify [host routing](../../tests/home/test_host.py) without a device.
Both checks run in the fast suite.

```sh
node --test tests/home/together.test.mjs
python3 -B -m unittest discover -s tests/home -p 'test_host.py'
```

In each job check the checkout, scenario results, **Paired suite**
summary and final cleanup. Compare the slower job with the
[serial baseline](https://github.com/happticde/mood-observer/actions/runs/52847562139/job/163596708500).
Record queue time and the sum of both job durations separately. Both
runners now pay the cost of starting an emulator and building the app.

The [host adapter](../../tests/home/host.py) starts desktop Chrome, runs
the [USB commands](../../tests/home/phone.py) and owns the test containers.
The [driver](../../tests/home/paired.mjs) uses the container's standard
input and output to reach the two browser debugging ports. A
[test adapter](../../tests/home/loopback.mjs) maps the expected HTTPS
service address to the publisher's same-origin HTTP route on `127.0.0.1`.
The service stays inside the disposable Docker network. USB simulates
transport. This does not verify certificates or deployment trust.
The driver receives read-only test files. The Docker socket and the
browser profiles stay on the host.

The runner creates one reverse port mapping for the publisher
and one forward for Chrome debugging. On success, failure or interruption,
check that it removes its own rules, test tabs, site data, temporary
desktop profile and services. A missing or ambiguous target, denied
authorization, skipped step, timeout, failed assertion or incomplete
cleanup fails the check. Follow the [runbook](home-runbook.md#check-both-devices-together)
to record separate results for desktop, emulator and physical Android.

### Phone pairing prototype

Try the [revised B4 journey](../product/user-journeys.md#pair-a-phone-at-home)
with the [local example](../../prototype/pair.html). The
[runner](../../tests/prototype/pair-server.mjs) listens on a random loopback
port. Open the printed address in a disposable desktop profile.

```sh
node tests/prototype/pair-server.mjs
```

The link in the desktop view opens the phone view in a separate tab.
On macOS with Swift, append `--qr` to render a real QR code with
[Core Image](../../tests/prototype/qr.swift). For an authorized Android test
profile, forward the printed port to the same loopback port using the
[USB instructions](home-runbook.md#manual-rehearsal). Only one port is
needed. Use the test phone's camera to open the link. Leave the service
on loopback, use a made-up password and remove only this test's
forwarding rule on exit. Stop the runner with Ctrl+C.

The QR contains a local link to a synthetic example. Only a tab identifier,
example identifier and action travel to the runner. The password is discarded
on the phone. The matching label, signed-in desktop, local approval, settings
and access are simulated. No actual accounts, device keys or observations
are involved. The [integrated QR check](#qr-pairing) and the
[manual alternative](#home-phone-pairing) exercise actual grants.

The [fast suite](#fast-checks-for-continuous-integration) runs the model
tests. Run `node tests/prototype/pair-browser.mjs` for the same two-profile
check as the Chrome job. It follows the phone link without camera hardware.
Verify mobile scanning separately on the Mac and authorized physical phone.

### Daily prototype

Open [prototype/index.html](../../prototype/index.html) directly in a
desktop browser. Use the [A2 tasks](../architecture/implementation-plan-v0.2.0.md#first-product-check)
with synthetic data. Let the owner try both layouts before discussing
the [revised interactions](../architecture/implementation-plan-v0.2.0.md#decisions-to-test-before-implementation).
No server, installation or credentials are needed.

The simulation bar switches between two authorized devices in one tab.
Reopen retains each device's in-memory copy. Next day advances the shared
calendar. A real reload clears the whole example. Initial setup syncs both
devices at home. Later syncs involve only the selected device. Away
simulates internet access without a route home. Offline has no network.

The [ten-indicator example](../product/user-journeys.md#find-a-favorite-among-ten-indicators)
starts with six events and four daily attributes. Each star change joins
the selected device's pending edits. **Done** reorders the buttons.
Sync both devices at home to share changes. The example applies each
indicator's last choice in simulated action order, regardless of which
device uploads first. To try paging, change Short break to a daily attribute.
Only the overflowing group gains arrows and a second page to swipe to.

By default, hold an indicator for half a second and release to record.
Keyboard activation stays untimed. For the one-tap check, choose **Tap or
click once** under **Personal preferences** during setup or in **Settings**.
The simulation shares this preference when both devices sync at home.

Run the [model tests](../../tests/prototype/daily.test.mjs) and
[startup tests](../../tests/prototype/startup.test.mjs) in the fast suite.
The workflow then runs the [browser check](../../tests/prototype/browser.mjs)
with the runner's Google Chrome. Use Node.js 24 and the disposable profile
created by the script. Set `CHROME_BIN` if Chrome is outside the default
macOS location.

```sh
node --test tests/prototype/*.test.mjs
node tests/prototype/browser.mjs
```

If the driver times out creating or attaching to the blank tab before
navigation, the [prototype runner](../../tests/prototype/startup.mjs)
logs the method and starts Chrome once more with a fresh profile after
clean shutdown and profile removal. The full journey must pass. A second
timeout, a browser-reported error, a failed check or failed cleanup stops
the run. Report any retry alongside the result.

Check pending and confirmed rows and the targeted correction. Verify that
[two impressions](../product/user-journeys.md#compare-two-impressions-after-sync)
appear one below the other in reverse capture order on both layouts.
The example's shared clock assigns a sequence number to each action,
including two recorded in the same minute. Answer before recording a
break. “Result at check-in” stays unknown when the live result turns green.

Check the names and contents of live regions in the accessibility tree
for premature results, including labels that differ from the visible text.
Verify that [today's answer or deliberate skip](../product/product-decisions.md#when-to-show-the-daily-signal)
is required even on the other device or with prompts off. Sync today's
decision at home and try again with a manual check in progress.
For the [device switch](../product/user-journeys.md#switch-while-the-phone-is-offline),
check the question and notice immediately after saving. Sync the desktop,
phone and desktop in that order. The last sync confirms receipt and clears
the notice on the desktop.

The automated check covers announcement text for A2.
The example cannot establish real device access, storage durability, encryption, delivery,
recovery or capture speed. Track the owner's feedback in
[A2 #69](https://github.com/happticde/mood-observer/issues/69).

### End-to-end examples

- **Recovery.** Record two breaks, lose device state and restore. Reopen
  offline. Check that the ordinary list shows both exactly once. Opening
  a record by its known identifier alone missed [this failure](https://github.com/happticde/mood-observer/issues/35).
- **Delivery.** Compare expected operations and assigned days on each
  authorized reader with the sender's queue and committed rows. An empty
  queue can coexist with a [missing edit](https://github.com/happticde/mood-observer/issues/45).
  Reverse the writers, vary whether the first device is offline or removed,
  and block each recipient in turn. Verify excluded content stays hidden
  and another account's draft survives.

## Publishing an accepted release

The [release workflow](../../.github/workflows/release.yml) runs only on
[manual dispatch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
The release owner controls publication. Merging a pull request never
publishes a release.

For v0.1.0, use the [accepted source](https://github.com/happticde/mood-observer/commit/2c81fa10dd214add5de2c42efd2cb065063b67b2)
from [the final report](https://github.com/happticde/mood-observer/issues/2#issuecomment-8123107379).
The workflow runs from a later commit on `main`. Its run header identifies
the automation revision. The **Accepted source** in the job summary
identifies the commit that the tag must resolve to.

1. After verifying the merge, open [Release Mood Observer](https://github.com/happticde/mood-observer/actions/workflows/release.yml).
   Select **Run workflow** on `main` and leave **Publish** unchecked.
   Review the source, acceptance report and proposed tag action in the
   summary. This preview has read access only.
2. The release owner (`jfk1987`) starts a new run on `main` with **Publish**
   checked. Only the publish job has write access to repository contents.
   It repeats the checks, creates the exact tag if needed, publishes the
   GitHub release and reads back both objects. It uses the automatic
   [workflow token](https://docs.github.com/en/actions/concepts/security/github_token).
   No separate credentials or deployment are involved.
3. After the run succeeds, record its link and the published release URL in
   [#2](https://github.com/happticde/mood-observer/issues/2). Verify the
   published version and compare the tag with the full accepted commit.
   For an annotated tag use the peeled `^{}` entry.

   ```sh
   git ls-remote --exit-code origin 'refs/tags/v0.1.0' 'refs/tags/v0.1.0^{}'
   ```

   Close #2 and mark it Done only after that comparison succeeds. The
   owner closes the milestone separately.

**Recovery.** After a lost response, preview again. A matching tag can be
reused. A matching published release is verified without changes. A
different target, draft, prerelease or changed acceptance report stops
publication. Inspect the state with the owner before proceeding. Never
move a tag or substitute the current branch tip. If `main` advanced,
start a fresh dispatch because a [rerun keeps the original revision](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).
If repository rules or [GitHub permissions](https://docs.github.com/en/rest/releases/releases#create-a-release)
block publication, record the failed run and keep #2 open.

**Local verification.** Run `node --test tests/release/release.test.mjs`
and, when available, `actionlint .github/workflows/release.yml`. The
[tests](../../tests/release/release.test.mjs) simulate GitHub responses,
including interrupted writes and conflicting tags. They cannot establish
hosted runner permissions. For a future release, review the version,
source, report link and revision, owner, release notes and workflow labels
in a pull request against that release's own acceptance evidence. The
[release script](../../.github/release.mjs) keeps the source fixed across
dispatches. A changed source requires new final acceptance.

## Device availability experiment

Run `python3 tests/devices/check_key_state.py` with Python 3.9+ and the standard
library. Compare the output with the [six schedules](../architecture/key-state-options.md#local-experiment).
The model also checks alternating sync, withheld updates and rejection
of a previously superseded state. A separate membership check tests
concurrent revocations and approvals with synthetic accounts.
History checks use system time zone data for Berlin, Tokyo and New York.
They cover date corrections, queued edits and both serial orders of two
block requests. They do not test key distribution or database locking.

## Security protocol experiments

Use Python 3.9+ with the same time zone data as above. The Node.js check
uses only built-in modules and was run on v24.24.0.

| Command | Scope |
| --- | --- |
| `python3 tests/devices/check_content_access.py` | Synthetic permissions, delivery in either order, provisional results, preserved comparisons, calendar changes and repeated local times. |
| `python3 tests/devices/check_recovery_transition.py` | Total loss with a stale snapshot, proof scope, competing recoveries, replay after pairing and explicit import. |
| `node tests/devices/check_webcrypto.mjs` | Match published AES-256-GCM and P-256 examples. Reject truncation, wrong keys and changed header fields. Check [signature format](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoverifyalgorithm-data-key-signature-callback) across two interfaces in Node.js. |

The Python checks assume verified proofs and atomic updates. The Node.js
check uses simple test bytes instead of the [proposed encoding](../architecture/security-protocol.md#encoding-and-key-roles).
It does not exercise key distribution, browser storage, the server or
interoperability with another runtime.

## Local unlock

Use Node.js 24.24.0 with [Argon2id support](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoargon2syncalgorithm-parameters).
Run the [B1 probe](../../tests/devices/check_unlock.mjs) on synthetic data.

```sh
node tests/devices/check_unlock.mjs
probe=$(mktemp -d)
node tests/devices/check_unlock.mjs --html > "$probe/unlock.html"
```

The first command verifies the published vector and measures native
Argon2id. The page measures the browser's built-in PBKDF2 baseline.
For the Argon2id comparison, unpack [hash-wasm 4.13.0](https://registry.npmjs.org/hash-wasm/-/hash-wasm-4.13.0.tgz)
from the npm registry in a separate temporary directory. Set `package` to
the unpacked package directory and run
`node tests/devices/check_unlock.mjs --html "$package" > "$probe/unlock.html"`.
The script checks the pinned digests of the license and Argon2 bundle
before including them. Keep the package and page outside the repository.

Open the same page in a desktop browser and on an Android device. The
test runs offline and requires Web Crypto. If local files lack access,
serve only the page directory over loopback with
`python3 -m http.server 8080 --bind 127.0.0.1 --directory "$probe"`.
Use [Android port forwarding](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)
and visit `http://127.0.0.1:8080/unlock.html`.
Keep the page in the foreground. Expect five unlocks after rejection
of a wrong local password, a changed account and a foreign snapshot. Report
only platform, browser version, algorithm, median and range or the failure.
See [timing scope and limitations](../architecture/protection-review.md#local-unlock).

## Browser and service experiment

Run `node tests/interop/run.mjs` from the repository root. The OpenSSL peer
must open the [published receiver example](../architecture/protection-review.md#what-the-implementations-verified)
and reject changed associated data before the live exchange. Expect four
successful cold starts and the final line reporting one active break and
no pending operations. The persistence result is reported separately.
See the [observations and limits](../architecture/security-experiment.md).

Use the local tools tested on macOS with Apple silicon.

- Node.js 24, a C17 compiler named `cc` and OpenSSL with HPKE support.
  The default `OPENSSL_PREFIX` is `/opt/homebrew/opt/openssl`.
- Google Chrome at its standard macOS location. For Brave, run
  `CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node tests/interop/run.mjs`.
- Docker running with a local `mcr.microsoft.com/dotnet/sdk:10.0-noble`
  image. The test disables pulls, mounts only the relay source directory
  read-only, builds inside a disposable container and publishes a random
  loopback port. No external package source is required.

The runner compiles a temporary OpenSSL peer, starts a loopback publisher
and launches headless browser processes with an isolated temporary profile.
It stops the publisher before the first restart. On completion it stops
the relay and removes its temporary files. Use synthetic data only.

## Device trust experiment

Run `node tests/trust/run.mjs` with the same Node.js, browser and Docker
setup as the [interop test](#browser-and-service-experiment). No compiler
or separate OpenSSL peer is needed. To repeat in Brave, run
`CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node tests/trust/run.mjs`.

The runner starts an empty ASP.NET Core service on loopback. It creates
six temporary browser profiles and simulates comparing fingerprints and
consulting a saved document. Use synthetic data only. Expect five success
lines covering registration, limited pairing, recovery, a withheld
revocation and competing recoveries. The driver reorders signed changes
in the browsers. The service commits only one history. The runner
stops the service and removes the profiles on exit. These restarts require
the local publisher. See [coverage and limitations](../architecture/device-trust-experiment.md).

## Pooled account isolation

Run the [A1 integration test](../../tests/postgres/check-isolation.sh) from
the repository root with Docker running. Have the .NET 10 SDK image
`mcr.microsoft.com/dotnet/sdk:10.0-noble` and the matching
`postgres:17-alpine` or `postgres:18-alpine` image locally. The Release
build restores [Npgsql 11.0.0](https://www.nuget.org/packages/Npgsql/11.0.0)
from NuGet for the test host only.

```sh
sh tests/postgres/check-isolation.sh 17
sh tests/postgres/check-isolation.sh 18
```

Each run creates a disposable cluster on isolated loopback. Trust authentication
is confined to that cluster. No host port or existing database is used.
`mood_migration` applies all [migrations](../../server/migrations)
in order and independently reads all stored rows. The host connects as
`mood_runtime` with schema usage and privileges to select, insert, update
and delete rows in `mood.account_operations`.
It checks ownership, active row-level security, lack of role memberships and
the absence of administrative, bypass and truncate privileges.

Expect three “Account isolation passed” lines, after migration, rollback
and worker retry. The [in-process host](../../tests/postgres/isolation/Program.cs)
compares unfiltered responses for A, B, no account and A with synthetic
expectations. Both accounts use the same operation identifier. Check that
foreign updates and deletes affect zero rows and that inserts for another
account and ownership transfers fail. The worker interrupts a write, lets
other requests reuse the connection and retries the entire
[transaction](../../server/AccountTransaction.cs). A changed PostgreSQL
backend process or leaked account setting fails the run.

This covers synthetic principals and one table. Repeat with
[authenticated sessions](#browser-sessions).
Device revocation, lost responses and restoration of the complete schema
remain part of [release verification](../architecture/implementation-plan.md#final-acceptance).

## Invitation registration

Use the [same Docker images](#pooled-account-isolation), Node.js 24 and
Chrome or Brave as in the [browser experiment](#browser-and-service-experiment).
These runs publish only the [test host](../../tests/postgres/registration/Program.cs)
on a random loopback port. The two disposable databases stay inside Docker.
The [browser probe](../../tests/postgres/registration/browser.mjs) uses a temporary
profile. All accounts and credentials are synthetic.

```sh
sh tests/postgres/check-isolation.sh 17 --registration
sh tests/postgres/check-isolation.sh 18 --registration
```

The [A2 checks](../../tests/postgres/registration/check.mjs) queue requests
on the policy row and confirm the order with PostgreSQL before releasing it.
Expect one creation and one rejection for the first invitation. Check both
orders of closure and redemption, expiry while waiting, revocation, retries
after duplicate names, and reopening after the last account is deleted.
The stale snapshot check expects a serialization failure and retries closure.

The inspector compares HTTP responses with committed accounts and checks
the first password with Identity while registration is closed. It checks
invitation digests and scans stored rows and service and database logs for
plaintext test secrets without printing them. The browser checks replay and
empty storage. This uses the [console policy](../architecture/decisions/005-instance-registration.md#registration-console)
and a same-origin fixture. Identity's default password rules are provisional.

## Browser sessions

Use the [registration setup](#invitation-registration) and an `openssl`
executable supporting `req -addext`. Node.js 24 strips TypeScript types for
the static fixture and may print an experimental feature warning.

```sh
sh tests/postgres/check-isolation.sh 17 --sessions
sh tests/postgres/check-isolation.sh 18 --sessions
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" sh tests/postgres/check-isolation.sh 18 --sessions
```

The [A3 driver](../../tests/postgres/sessions/check.mjs) starts two disposable
[service instances](../../tests/postgres/sessions/Program.cs) on random
loopback ports. Only the test hosts expose the isolation probes. Expect
four [authenticated isolation](../../tests/postgres/sessions/isolation.mjs)
passes after rejected requests, logout, expiry and restart. Each repeats
the one-connection checks with the same operation ID on two accounts.
Inspect committed rows separately. One worker retries successfully after
rollback. A worker signed out between attempts must receive 401.

The [browser probe](../../tests/postgres/sessions/browser.mjs) serves the
client on `localhost` and the API on `127.0.0.1` with third-party cookies
restricted. It pins a temporary certificate key in a disposable profile.
HTTPS terminates at the loopback proxy. Expect rejection of a second
publisher and redirects, local lock after a failed account switch, and
server revocation after retrying an offline logout. A service restart
keeps a valid session. A browser restart requires sign-in.

The probe compares forwarded requests and responses for both accounts
in memory, including the previous handle on a failed switch and its retry.
It checks cookies, web storage, IndexedDB, Cache Storage, headers and
browser diagnostics. See the [traffic review](../architecture/protection-review.md#two-accounts-across-the-session-boundary).
The driver scans database rows and service and database logs for
plaintext test secrets. See the
[session review](../architecture/security-architecture.md#browser-session-review)
for trust and deployment limits. The test advances the account generation
directly. The [password reset checks](#password-reset) exercise the real transitions.

## First enrollment

Use the [session setup](#browser-sessions) and the temporary unpacked
`package` directory from [local unlock](#local-unlock). The test publisher
checks the pinned files before serving Argon2id in the page. Retry workers
receive neither the local password nor derived keys.
No browser dependency is installed in the project.

For focused work, select the affected [groups](#parallel-enrollment) and
[variants](#diagnostic-runs). The feature sections describe the available
coverage. Follow the [scope of the change](#choosing-checks) when selecting
checks from linked sections.

For final acceptance, run the identity check and the full matrix below.
Cross-reference the same complete matrix from each feature. Run the
separate device and offline checks as documented.

```sh
node tests/devices/check_identity.mjs
node tests/postgres/parallel-enrollment.mjs --matrix "$package"
```

The [identity check](../../tests/devices/check_identity.mjs) opens the
recovery package separately and matches all six private keys to public
points. The [browser check](../../tests/postgres/sessions/first-device.mjs)
uses synthetic data. Expect no write callback with either answer missing,
a pending vault after interrupted activation, and one grant after lost
responses, a mismatched reply and a failed IndexedDB write. Inspect
storage and traffic in memory. Check password rejection, changed vault
bindings, offline unlock, tab locks and loss of site data.

The [service check](../../tests/postgres/sessions/enrollment.mjs) compares
both committed rows, rejects substituted identities and cross-account
requests, and repeats the session checks. The browser loads the test
publisher before going offline. This tests [first enrollment](../architecture/security-architecture.md#first-enrollment)
without a cached shell. The same runs include the revision checks below.

### Parallel enrollment

During final acceptance, start the [runner](../../tests/postgres/parallel-enrollment.mjs) early.
Use the same merged commit and pinned bundle for all checks. Run independent
checks alongside it as capacity allows. Avoid starting a second copy of
the enrollment checks while diagnosing a slow group.

The matrix runs Brave on PostgreSQL 18, Chrome on 17 and 18, and Chrome
on 18 with `PAIRING_RECOVERY=1`. Set `BRAVE_BIN` and `CHROME_BIN` to
distinct executables if the macOS defaults do not apply. The runner
checks the pinned bundle and browser paths before building any hosts.
The last optional argument limits concurrent groups across the whole
matrix (1–4, default 4).

| Group | Checks |
| --- | --- |
| `core` | Enrollment, pairing, revocation, recovery, service checks and isolation after restore |
| `sync` | Conflicts, undo, confirmed import and alternating writers |
| `history` | Earlier uploads with and without forwarding, calendar changes and delayed delivery |
| `peers` | Both recipient orders and paired writers with the first device offline |

Each group has its own services, databases and disposable profiles. It
preserves the restarts within each scenario and checks another account's
pending edit. The serial path also shares that account across groups.

#### Accepting enrollment results

For final acceptance, use the full `--matrix` command above. Record each
attempt in the issue as it finishes. Include the variant, group, UTC start
and finish, duration and any failure. Preserve the first failure even after a pass.
Use elapsed wall time for the total, including retries and overlapping
Android checks. Report Android and matrix durations separately.

| Final status | Evidence for this candidate |
| --- | --- |
| `passed on first attempt` | All 16 groups passed without a retry. |
| `passed after retry` | Functional coverage is complete. Record the original failure separately when assessing reliability under parallel load. |
| `failed` or incomplete run | Hold acceptance. Investigate before restarting the full matrix. |

Both passing outcomes require exit zero and **16/16 groups, 176/176
results** in one invocation. Each variant needs the [ordered results](../../tests/postgres/enrollment-results.mjs)
for core (27), sync (8), history (7) and peers (2). The recovery variant
must use its own upgrade path. The measured time and byte count may vary.
Each group must also finish its account checks, print its own completion
message and exit successfully after cleanup. Keep the expected sequence
in sync with any intentional changes to the scenarios.

#### Targeted retries

After all initial workers exit, the runner automatically retries only
groups that timed out creating or attaching to the browser's blank target
before navigation. The driver must identify its own deadline. The worker
must report the matching group and method and exit with code 75. For
example, one eligible Brave 18 core timeout means 17 worker launches.
The other 15 successes stay in memory. A fresh worker repeats the entire
failed group with the same settings and new services, profiles and databases.
Only a complete successful attempt counts. The same worker limit applies.

There is one retry at most per group. Two initial timeouts on the same
browser suggest a shared problem and stop automatic retries. So do
assertions, inconsistent results, missing evidence, unexpected exits and
cleanup failures. Interrupting the runner stops scheduling and lets active
workers clean up. Investigate any repeated or suspected shared failure,
even if a separate run passes. Record the cause if known.

Keep the checkout or extracted archive, dependencies, browser installations
and timeouts fixed. The runner checks source files, Git HEAD when available,
the pinned bundle, browser executables and Docker image IDs before the run
and after each batch. These checks cannot detect a change reverted between
checks or a different browser behind an unchanged wrapper. Discard results
if inputs changed. Never combine separate invocations or copy individual
results out of failed groups.

#### Diagnostic runs

For one variant use `17` or `18` in place of `--matrix`. For one group
use `--enrollment-group` with its [group name](#parallel-enrollment).
Match the serial command's `CHROME_BIN` (also for Brave) and
`PAIRING_RECOVERY`. These commands have no automatic retry. They cannot
complete an earlier matrix.

```sh
node tests/postgres/parallel-enrollment.mjs 18 "$package" 2
sh tests/postgres/check-isolation.sh 18 --enrollment-group "$package" peers
```

Run `node --test tests/postgres/parallel-enrollment.test.mjs` to check
scheduling and failure handling without Docker. Report the matrix and
the other [acceptance checks](../architecture/implementation-plan.md#final-acceptance)
separately, including the local desktop and Android results.

### Supplemental delivery and Android roles

Run these [#59 checks](https://github.com/happticde/mood-observer/issues/59)
from a clean checkout. Start with the short tests. They exercise both
approval orders, interrupted setup, account cleanup and the actual
[worker entry point](../../tests/postgres/sessions/check.mjs) in child
processes. They simulate browser, service, Docker and device failures.

```sh
node --test tests/postgres/sessions/supplemental.test.mjs
node --test tests/postgres/sessions/worker.test.mjs tests/postgres/sessions/android.test.mjs
node --test tests/postgres/parallel-enrollment.test.mjs
```

For integration use Node.js 24.24.0, desktop Chrome, the
[session prerequisites](#browser-sessions) and PostgreSQL 18. Prepare
the [pinned bundle](#local-unlock) outside the checkout for each new
environment. From the repository root, run any one of the following
checks independently. The first is the ordinary approval control.

```sh
package=$(mktemp -d)
curl -fsS https://registry.npmjs.org/hash-wasm/-/hash-wasm-4.13.0.tgz -o "$package/bundle.tgz"
tar -xzf "$package/bundle.tgz" -C "$package" package/LICENSE package/dist/argon2.umd.min.js
package="$package/package"

sh tests/postgres/check-isolation.sh 18 --enrollment-group "$package" peers
node tests/postgres/parallel-enrollment.mjs --focused "$package" supplemental
```

In the [delayed case](../../tests/postgres/sessions/calendar-browser.mjs),
send the full reader's empty history before approving the limited writer.
Two visits must show no active break, two provisional gaps and no pending write.
After the approval evidence arrives, check both original operations and days
exactly once on each visit. In the blocked case, keep the first device closed.
Expect no relay copies to the blocked reader. Approve its return, drop a
committed reply and restart the writer. Compare both visits with the two
committed rows. Each case must release its own account and preserve the
other account's encrypted vault and pending edit. Expect zero enrollments
after final teardown.

For each physical role, connect one authorized Android test device by USB.
Enable [USB debugging](https://developer.android.com/tools/adb), approve
the computer and make `adb` available on PATH or set `ADB` to its executable.
Use only a dedicated test profile. Unlock the screen, open Chrome and keep
it in the foreground. Run the roles separately with the same bundle.

```sh
node tests/postgres/parallel-enrollment.mjs --focused "$package" android-limited
node tests/postgres/parallel-enrollment.mjs --focused "$package" android-full
```

| Android role | Visits | Ordered results |
| --- | ---: | --- |
| Limited writer | 64 | 17 covering both recipient orders, peer delivery, calendar changes, import, undo, alternating sync and conflicts |
| Full reader and recovery screen | 46 | 12 covering recipient order, peer delivery, calendar changes, alternating sync and read-only recovery |

The [Android adapter](../../tests/postgres/sessions/android.mjs) uses a
new tab and temporary loopback ports. It requests a screen wake lock for
the test page. Visits reload the foreground page with its local database.
The other devices use disposable desktop profiles. A loopback proxy
simulates the transport to the local service. Android background permissions
remain unchanged. Run [offline restart](#offline-recording-and-restart)
separately to cover cold browser starts. Record deployed transport and
background execution as unverified by these fixtures.

Require the start marker, every ordered result, the completion marker
and parent exit zero. The worker verifies visit counts, empty test storage,
tab closure and removal of its forwarding rules. Keep the device connected
through cleanup. An interrupt lets the active worker finish and fails the run.
Focused runs have no automatic retry. Record the revision, UTC start and
finish, results, exit and each failed attempt separately. Repeat on the
merged revision. These checks do not contribute to the 176 matrix results.

### Serial enrollment

To investigate state shared across scenarios, run the affected variant
in one environment. Choose a command below or the [recovery variant](#limited-pairing).

```sh
sh tests/postgres/check-isolation.sh 17 --enrollment "$package"
sh tests/postgres/check-isolation.sh 18 --enrollment "$package"
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" sh tests/postgres/check-isolation.sh 18 --enrollment "$package"
```

## Encrypted revisions

Run `node tests/devices/check_revision.mjs` and the
[`core` group](#parallel-enrollment). The
[Node check](../../tests/devices/check_revision.mjs) opens the same
synthetic revision with the device key and the recovery document. It
changes every signed field, swaps copies and changes associated data.
The fixture supplies the [test adapter](../../tests/interop/web/hpke.mjs)
for Hybrid Public Key Encryption. Run the [OpenSSL exchange](#browser-and-service-experiment)
to check that adapter independently.

The [browser](../../tests/postgres/sessions/revision-browser.mjs) stages
an edit offline. Expect one server row after losing the reply, restarting
the browser and retrying. Check failed local transactions, a lock during
authorization, a changed receipt, fresh encryption of the same edit and
a different pending edit under the same ID. The last must survive a
delayed reply and produce a conflict.

The [service test](../../tests/postgres/sessions/revisions.mjs) reuses the
operation ID in a second account. A third loopback host connects to the
first database. Wait for two independent inserts at the same PostgreSQL
lock. Both must return the same evidence for the second account. Check
foreign requests, replay, expiry, logout and substituted signatures.
The [driver](../../tests/postgres/sessions/check.mjs) restores three snapshots
into separate databases in the disposable cluster. Each restore compares
all durable tables and checks that sessions and both challenge tables are
empty. Compare both accounts' bytes, recovery opens and runtime isolation.
Scan traffic, logs, database rows and the dumps for synthetic plaintext.
See [coverage and limits](../architecture/security-architecture.md#one-writer-and-a-lost-reply).

### Authenticated isolation after restore

The [`core` group](#parallel-enrollment) starts a fourth loopback host on
the first snapshot, taken after retirement and before content recovery.
Expect a live session from the source to fail on the copy and a new session
from the copy to fail on the source. A fresh password reset proof from
the retired writer must fail.

Look for “Authenticated account isolation, rollback and worker retries
passed after database restore.” The [same probes](../../tests/postgres/sessions/isolation.mjs)
reuse one connection as `mood_runtime` for two accounts and an unauthenticated
request. They compare unfiltered reads and committed writes, reject foreign
changes and retry two interrupted jobs. Only the job with a valid session
may commit. The later recovery and conflict snapshots use direct database
checks. All three restores reuse the cluster's existing roles.

## Limited pairing

Run `node tests/devices/check_delivery.mjs` to check delivery. For changes
to upgrade approval, check the [`core` group](#diagnostic-runs) with
`PAIRING_RECOVERY=0` and `PAIRING_RECOVERY=1`. The [full matrix](#parallel-enrollment)
includes both paths. For a [serial run](#serial-enrollment), add the
recovery path with the same pinned test bundle.

```sh
PAIRING_RECOVERY=1 sh tests/postgres/check-isolation.sh 18 --enrollment "$package"
```

The [direct check](../../tests/devices/check_delivery.mjs) gives the
recipient all ciphertext, including recovery copies. Only the addressed
morning key opens. Check substituted fields, an invalid date, a different
account and both signed upgrade paths.

The [two profiles](../../tests/postgres/sessions/pairing-browser.mjs)
compare fingerprints and interrupt approval. Expect a new comparison
after expiry. Reject a different invitation, an altered configuration
and an interrupted local write. Restart before dispatch and after losing
the reply. Expect one copy for the morning and none for yesterday until
a separate upgrade. Inspect the applicant's encrypted vault and repeat
the direct key checks. Recovery uses a new login and synthetic encrypted
backup bytes. The browser loads the publisher before going offline.

The [service check](../../tests/postgres/sessions/pairing.mjs) signs
independent requests. Check role substitution, replay, scope, expired
comparisons, recovery and foreign writes. Compare pairing rows, copies
and runtime isolation before and after the [restore](#encrypted-revisions).
See [coverage and limits](../architecture/security-architecture.md#limited-pairing-and-a-separate-upgrade).

## Device blocks

The [`core` group](#parallel-enrollment) exercises
[temporary blocks](../architecture/security-architecture.md#temporary-device-blocks).
Use `peers` for recipient order and `history` for delayed delivery on return.

- The [driver](../../tests/postgres/sessions/check.mjs) locks one account.
  Wait for PostgreSQL to confirm that two services have queued in order.
  The [block checks](../../tests/postgres/sessions/blocks.mjs) reverse that
  order and repeat with a third, limited reader. Expect one successful
  account-only block in each race. Exercise the last full-history device
  and the last remaining limited reader separately.
- Reject stale, substituted, foreign and self-return proofs. Check all
  devices blocked, recovery and return with a limited peer. Reject
  [password reset](#password-reset) proofs from before and during a block.
  Block a writer between
  [worker attempts](../../tests/postgres/sessions/revisions.mjs) and expect
  no new row. Check the unaffected account and compare the block, grants
  and copies after restoring the dump.
- In the [browser profiles](../../tests/postgres/sessions/pairing-browser.mjs),
  lose a block response and query the list. Stage offline, retry while
  blocked and restart. Expect identical encrypted bytes in the queue.
  After peer approval the next retry commits once. The recovery variant
  also blocks both devices and restores the first with the saved document
  and encrypted backup.

## Password reset

Run the [`core` group](#parallel-enrollment) with synthetic credentials.

- The [service checks](../../tests/postgres/sessions/resets.mjs) queue two
  redemptions on the same account row. Expect one winner. Reject spent
  codes, foreign accounts, expired challenges, changed passwords and
  replayed signatures. A configured limited reader can reset without
  receiving older history. A fresh sign-in and password confirmation
  can replace a lost code once.
- Interrupt a [worker](../../tests/postgres/sessions/revisions.mjs)
  after rollback on each path. The old session must fail on retry.
  The other account can still upload its prepared edit. Check the
  original grants, blocks, copies, password generation and verifiers
  after restore. Exclude sessions, revision challenges and reset
  challenges from the dump.
- The [browser checks](../../tests/postgres/sessions/reset-browser.mjs)
  discard a committed replacement reply and interrupt local device
  approval. Compare the encrypted vault and queued edit across restart.
  Both paths invalidate the peer session. Expect one upload after
  sign-in, unlock and a fresh device proof. A reset in a different
  account's tab leaves the current writer unlocked. Inspect synthetic
  traffic, local storage, database rows and logs for unexpected secrets.
  See [service limits](../architecture/security-architecture.md#password-reset).

## Permanent device removal

Run `node tests/devices/check_revision.mjs`, `node tests/devices/check_delivery.mjs`
and the [`core` group](#parallel-enrollment). For delivery after removal,
include [`history` and `peers`](#calendar-and-delayed-delivery).
Use only synthetic accounts. See [B7 scope and limits](../architecture/security-architecture.md#permanent-device-removal).

- The direct checks verify signed grants, each changed field, historical
  receipts, an invalid successor and stale confirmations.
- The [browser checks](../../tests/postgres/sessions/revocation-browser.mjs)
  hide a change and give the old reader a usable copy. Interrupt the
  durable update before confirming. Reopen offline and replay the old
  state. Expect no upload. Interrupt replacement of the queued attempt
  and lose the next reply. Check one operation, fresh ciphertext and
  rejection of every new copy by the old reader.
- Review the queue and try to retire after adding another edit. Verify a
  new review, explicit consent and the saved content key are required.
  Interrupt dispatch, sign-out and local deletion. Check the other
  account's encrypted queue byte for byte. When remote removal wins,
  preserve local work across restart and reject device password reset.
- The [service checks](../../tests/postgres/sessions/revocations.mjs)
  serialize two removals during a worker retry. Reject a stale parent,
  a preexisting return proof and a limited device revoking a full reader.
  Check confirmation scope, both last-device rules, session invalidation
  and the revoked writer. Compare access, grants and copies after restore.

## Content recovery and fresh start

Run the [`core` and `sync` groups](#parallel-enrollment) with synthetic data. Also run
`node tests/devices/check_identity.mjs`, `node tests/devices/check_revision.mjs`,
`node tests/devices/check_delivery.mjs`, `node tests/devices/check_recovery.mjs`
and `python3 tests/devices/check_recovery_transition.py`.

- The [direct client check](../../tests/devices/check_recovery.mjs)
  interrupts a confirmed change before commit. Retry with explicit
  consent. Check two generations against the same saved document. Reject
  omitted evidence, a foreign record, swapped copies, a mismatched parent
  and duplicate operations.
- The [browser checks](../../tests/postgres/sessions/recovery-browser.mjs)
  withhold a removal, interrupt a read and lose a committed reply. Restart
  between batches and abort the second local write. Expect one transition,
  three locally readable records and one new reader. Reopen offline and
  find both breaks once each in the ordinary list. Verify that a missing
  preview receipt can be retried.
- Restart the test service before the completed archive checks. Expect no
  revision download for an intact archive. Remove or swap a sealed row,
  restart the browser and verify the provisional warning. Reject a wrong
  document. A shortened reply must report one unresolved row and a safe
  next step. Abort the repair write, restart and retry. Expect one repair,
  both read-only breaks visible offline and no download on the next resume.
  Check one recovery transition, no uploads and unchanged encrypted queues.
  Check that both old readers fail to open new copies. Require new approval on a returning
  profile. Check the separate loss warning, document answers and explicit
  fresh start. Compare the old queue and the other account byte for byte.
- The [paired browser check](../../tests/postgres/sessions/sync-browser.mjs)
  resumes an older checkpoint and rejects a reply that skips a saved row.
  Across three pages, six committed edits including one targeted undo
  leave four read-only breaks. With a count-only checkpoint, report an
  unidentified interior gap and repair a missing final row by its saved
  operation. Unlock the recording screen offline, check
  its provisional warning and lock it again. Repeated sync must upload
  no archived operation. The [offline check](../../tests/devices/check_offline.mjs)
  also covers a child arriving before its parent, moves and broken chains.
- The [service checks](../../tests/postgres/sessions/recovery.mjs) sign
  stale and substituted requests independently. Retry an account job after
  recovery. Expect 401 and no write. Reject prior grants, sessions, resets
  and challenges. Restore a second dump and compare the archive, grants,
  credentials and encrypted revisions. Repeat runtime isolation checks.

See [B8 coverage and limits](../architecture/security-architecture.md#content-recovery-and-fresh-start).

## Signed user archives

Use the [local unlock bundle](#local-unlock), Node.js 24 and the
[browser session prerequisites](#browser-sessions). Use only disposable
profiles, loopback services and synthetic accounts. Run the direct and
offline checks, then repeat the affected enrollment groups on the same
revision. Repeat the two offline commands with Brave via `CHROME_BIN`.

```sh
node tests/devices/check_archive.mjs
node tests/offline/archive.mjs "$package"
node tests/offline/run.mjs "$package"
for group in core sync history peers; do
  sh tests/postgres/check-isolation.sh 18 --enrollment-group "$package" "$group" || exit 1
done
```

- The [direct checks](../../tests/devices/check_archive.mjs) simulate
  noon approval and paged reads. Expect two active breaks in the full
  view and one in the phone view. Inspect test copies independently.
  Check both moves across the grant, the original day after a zone change,
  late uploads, undos, older observations, removal and two generations.
  Reject changed signatures, foreign or extra rows, missing recovery
  copies, conflicting drafts and the wrong unlock material.
- The [offline reader](../../tests/offline/archive.mjs) uses a separate
  profile for each scope and a simulated enrollment for the unrelated
  account. Stop the publisher before opening either file. Interrupt the
  isolated save and retry. Check read-only days, lock, cold reopening,
  stale evidence, a missing undo, headers, diagnostics and cached bytes.
  The unrelated encrypted queue must survive a matching operation ID.
- The [peers group](../../tests/postgres/sessions/calendar-browser.mjs)
  exports through the authenticated controller. Drop a read reply, retry,
  block the recipient and check both accounts' queues. The
  [core group](../../tests/postgres/sessions/recovery-browser.mjs)
  includes signed export after total loss. Check the original breaks,
  rejection of both old readers and the replacement write. Include the
  direct checks under [recovery](#content-recovery-and-fresh-start),
  [conflicts](#competing-device-changes) and [calendar](#calendar-and-delayed-delivery).

See the [format and trust limits](../architecture/security-architecture.md#signed-user-archives).
These fixtures use the test encryption provider. Include these checks
alongside the full matrix in [local acceptance](../architecture/implementation-plan.md#final-acceptance).

## Competing device changes

Run the [`core` and `sync` groups](#parallel-enrollment) with synthetic data. Run
`node tests/devices/check_conflicts.mjs` and the direct checks in
[content recovery](#content-recovery-and-fresh-start).

- The [direct checks](../../tests/devices/check_conflicts.mjs) deliver a
  signed approval, its dependent grant and independent removals in both
  orders. Reject a changed target, incomplete ancestry and valid signatures
  omitting a tip, removal or suspension. Replay covered evidence and add
  a late sibling. The [recovery check](../../tests/devices/check_recovery.mjs)
  includes a competing recovery that already committed.
- The [browser checks](../../tests/postgres/sessions/conflicts-browser.mjs)
  interrupt a key copy, an upload and a local conflict write. Queue a
  worker behind verification. Restart, edit offline and retry from
  another tab. Expect no pairing or revision dispatch for A while B
  uploads. Lose a committed resolution reply. Check both encrypted
  attempts before the first resumed upload and verify the old reader
  cannot use either copy. Repeat with mutual removals and two recoveries.
  Only a third, confirmed identity can resume. Retain the old queue.
- The [service checks](../../tests/postgres/sessions/conflicts.mjs) pause a
  revision worker after rollback. Commit a common successor and reject
  stale retries, challenges, abandoned comparisons and excluded readers.
  Verify a fresh request and rotated write. Restore a third dump and
  check exclusion visibility with the runtime role in both databases.

See [B9 coverage and limits](../architecture/security-architecture.md#competing-device-changes).

## Offline recording and restart

Use the [local unlock bundle](#local-unlock), Node.js 24 and the
[browser session tools](#browser-sessions). Only use synthetic accounts.
The [C1 publisher](../../tests/offline/publisher.mjs) builds the static files
in memory. The [driver](../../tests/offline/run.mjs) supplies temporary
enrollment responses on a second loopback port. No installation is needed.

```sh
node tests/devices/check_offline.mjs
node tests/devices/check_delivery.mjs
node tests/offline/run.mjs "$package"
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node tests/offline/run.mjs "$package"
```

- Check two independent taps at the same instant, undo in either order
  and both sides of the recipient's day boundary.
- The [browser checks](../../tests/offline/check.mjs) upgrade an existing
  database, reject a mixed build and a worker unlock, then stop both
  servers before saving. Expect two full offline restarts, rejection of
  the wrong local password and only the selected break undone. Compare cached
  bytes, locked controls and both accounts' encrypted rows.
- Abort after the first request succeeds. Simulate a quota error during
  the second write. Lock during a transaction, switch accounts from a
  second tab while encryption waits and simulate an overdue idle timer.
  Expect no partial save or stale confirmation. Substitute a foreign
  record and simulate eviction by clearing the disposable database.
- Use the [`core` group](#parallel-enrollment) for real service transactions.
  After a lost upload reply, verify that a retry leaves one local
  record, one server row and no pending attempt.

For Android, run `node tests/offline/run.mjs "$package" --manual`.
Use [port forwarding](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)
with the printed publisher port on both ends. In a regular Chrome tab,
open the printed `/prepare/` address. Prepare a synthetic account with
a disposable local password. Keep its ID for the test. This setup simulates
activation locally without installing a certificate on the phone.
Open the recording page and wait for “Ready to reopen offline.”

Stop both servers with Ctrl+C and disconnect the forwarding rule.
Unlock and record twice. Fully stop Chrome, reopen the same root address
offline and verify the locked state. Try a wrong local password, unlock and
undo one break. Repeat the cold start. Expect one remaining break and three
pending edits. For the failure cases, repeat the interruptions from the
browser checks on this test page only. Keep the account, local password and
rows out of test reports. See [coverage and limitations](../architecture/security-architecture.md#offline-recording-and-restart).

## Alternating writers and confirmed import

Use the [`sync` group](#parallel-enrollment) for browser scenarios and
`core` for service transactions. Include [offline restart checks](#offline-recording-and-restart)
when the change affects local storage or reopening. Direct checks include
`node tests/devices/check_revision.mjs`, `node tests/devices/check_recovery.mjs`
and `node tests/devices/check_conflicts.mjs`. Use synthetic accounts only.

- The [browser test](../../tests/postgres/sessions/sync-browser.mjs) uses
  two temporary profiles. After comparison, close each browser and verify
  no live session before opening the next one. Deny background sync where
  available. Drop a committed reply in each direction and reconnect twice.
  Compare operation IDs, active breaks and pending counts. Two taps at
  the same instant survive independently. Replays keep the targeted undo.
- On a separate account, commit a break and its undo. Send only the undo
  as an individual copy and both edits through history. On each of two
  visits, run ordinary sync alone. Expect one inbox read, two distinct
  operations, no active break and no pending change. Check that the peer
  requests only the addressed copy and makes no receipt lookup.
- Withhold the next pair from history and deliver just its undo. An empty
  inbox must leave one gap, even after an earlier complete summary.
  Record an unrelated break offline and restart. Deliver the missing
  history in reverse order with a duplicate batch. Expect both undos to
  hold, the gap to close and only the independent break to remain active.
  The [direct checks](../../tests/devices/check_transfer.mjs) also reject
  invalid targets, competing successors and changes outside the grant.
- Revoke the paired writer with one unacknowledged and one unsent break.
  Pair again with a fresh limited grant. Decline import, try a wrong
  local password and another account, change a receipt and interrupt the
  local transaction. Confirm again after restart. Expect one new upload
  with its original ID, the old queue unchanged and no receipt lookup for
  the older day or an edit after a known removal. Check a separate
  [fresh history](../../tests/postgres/sessions/recovery-browser.mjs).
- Sync a break to both devices. Record an independent break offline on
  the phone, once with and once without a pending undo of the shared
  break. Commit the desktop undo and revoke the phone. Pair again with
  limited access and sync before importing. Keep a new draft pending.
  Reject a changed receipt for the competing undo and interrupt the
  import write. Compare all encrypted queues. Confirm, lose the imported
  break's upload reply, restart and confirm again. Expect one local copy
  and one server row under the original ID. The desktop undo still
  applies. The phone's conflicting undo stays in the unchanged archive.
  The [direct checks](../../tests/devices/check_offline.mjs) also cover
  dependent moves and competing drafts.
- The [service checks](../../tests/postgres/sessions/pairing.mjs) exercise
  session and device proofs, blocks, stale grants and operation collisions.
  A temporary block on the first enrollment must still pause peer uploads.
  After permanent removal, reject any attempt that includes a copy for it.
  Compare [stored copies](../../tests/postgres/sessions/revisions.mjs) and
  runtime isolation after restore. A recovered generation must not receive
  the first device's previous copies through ordinary sync.

See [scope and remaining checks](../architecture/security-architecture.md#alternating-writers-and-confirmed-import).

## Calendar and delayed delivery

Choose the [group](#parallel-enrollment) by scenario. Use `history` for
calendar and delayed delivery, and `peers` for recipient order and sync
while the first device stays offline.
Include [alternating sync checks](#alternating-writers-and-confirmed-import)
when shared sync behavior changes. Direct checks with synthetic data include
`node tests/devices/check_envelope.mjs`, `node tests/devices/check_transfer.mjs`
and `python3 tests/devices/check_content_access.py`.

- The [direct checks](../../tests/devices/check_transfer.mjs) delay a
  parent, repeat a shorter summary and upgrade a limited view. Check
  that a previous undo still opens and gains a parent on retry.
  Repeat an interruption across three pages. A larger list with a
  different last operation, day or configuration must leave the
  original gap open even when no known operation is missing.
  Try altered [envelopes](../../tests/devices/check_envelope.mjs),
  a different grant, a foreign account and an excluded recipient.
- The [browser test](../../tests/postgres/sessions/calendar-browser.mjs)
  pairs a full reader and a limited writer. Start with empty summaries
  and the approval days. Block the second recipient in grant order, then
  repeat with the first. Each time, save one break offline on the first
  device and sync twice. Expect no sends or checkpoint changes for the
  blocked reader. The active reader must see every break once on both visits.
- After each approved return, reject a device list for another root.
  Drop the first successful relay reply and restart the sender. Check the
  saved checkpoint before retrying. Visit both readers twice. Expect the
  original IDs and days, no gaps or pending edits and just two uploads
  and two rows across both orders. Compare the other account's encrypted
  vault and queue after the calendar checks.
- On a separate account, keep the first device authorized and
  closed. Save two breaks offline on the limited device, reconnect twice
  and sign out. Check both edits on two separate full-reader visits.
  Repeat in reverse with two new breaks. Sync the first device once and
  visit each peer twice more. Expect four original IDs on their assigned
  days, four uploads, four rows, no gaps and no pending work.
- The calendar and rotation case
  creates four profiles. Interrupt a transfer of 65 breaks after
  64 references and 16 edits. Restart the recipient and reopen the
  supplier's vault. Expect 48 missing IDs and one unfinished summary.
  Add a break and deliver both new pages twice in reverse order.
  Check all 66 IDs exactly once, no gaps, a final list and no further
  relay traffic on an unchanged send.
- Continue to 129 committed breaks. Measure wall time and
  combined request and response body bytes from configuration refresh
  through the first offline save. Exclude sign-in, pairing, HTTP headers
  and browser startup. No history request may precede that save in this
  interval. This measures local loopback performance only.
- In the [offline screen](../../tests/offline/check.mjs), capture during
  a zone change. Unlock again. Expect the original day and an explicit
  move button. Confirm the move and reopen offline to see the corrected day.
- Switch from Berlin to New York. Lose the first batch reply, abort a
  local write and restart with 48 missing IDs and 64 unseen references.
  Remove a fourth enrollment,
  lose an upload reply and retry. Expect the original day, operation
  and fixed grant. Check the new zone on subsequent taps. Request only
  the missing records from a full reader. Deliver the request and the
  two new author copies out of order. Reopen the full reader and lose
  the first summary reply. Reopen it again and verify that it sends
  exactly the 112 missing edits. Duplicate and reverse batches.
  Verify that the list remains provisional until every known gap closes.
- Move the earlier break into scope and back. Inspect every decrypted
  message sent to the limited device for the hidden day and parent.
  Expect a removal, a retained stale undo and no stale upload.
- Have the full peer upload a control break before removing the first
  device. Save another break and restart the full peer. Lose the committed
  reply, lock, unlock and retry. Expect two requests for the same operation,
  one stored row and no copy for the removed device. Check both breaks on
  the limited reader and retain its stale undo.
- Temporarily block the full reader. Record a new break offline on the
  limited device. Drop the upload reply, restart and retry. Expect no
  relay send to the blocked reader. Approve its return, drop the relay
  reply and restart with only the stale undo pending. Deliver the
  repeated copies in reverse order.
  On each of two visits the full peer must show that break once on its
  assigned day, with no gaps or stale undo. Check one server row and no
  new upload after the relay interruption. Reopen the removed device
  and verify that sync leaves its unsent edit local. The
  [revision check](../../tests/devices/check_revision.mjs) also rotates
  queued copies from before removal and from an older client at the same
  membership revision. Verify recovery against the actual author.
- Have the limited writer upload two breaks with distribution paused
  before the first device is removed. Run once with the first device
  forwarding both edits and once with it offline. After removal, use
  ordinary sync to upload a third break. Alternate the two
  surviving devices twice. Expect all three breaks exactly once on their
  assigned days, with the original operation IDs and no gaps. Undo one
  earlier break and repeat. Expect two active breaks, no missing parent
  and no duplicate server rows.
- Check service concurrency and isolation.
  Race two [conditional writes](../../tests/postgres/sessions/revisions.mjs)
  across services. Verify [author reads](../../tests/postgres/sessions/pairing.mjs)
  before removal and again across a page of 16 operations and a final
  page of one after removal. Check the exclusive cursor and verify
  that only the author's records and own device copies are returned.
  Reject foreign accounts, wrong keys and
  reuse of a challenge. Check one winner, replay, foreign parents and a new
  generation. Check [relay](../../tests/postgres/sessions/relay.mjs)
  pagination, blocks, removal, different accounts, row policies and restore.

See [C3 coverage and limits](../architecture/security-architecture.md#calendar-and-delayed-delivery).

## PostgreSQL isolation experiment

With Docker running and a local `postgres:18-alpine` or `postgres:17-alpine`
image, run `sh tests/postgres/check-rls.sh 18` or substitute `17`. The script
starts a disposable cluster without network access, host mounts or downloads.
Expect “Account isolation passed” for both the original and restored databases.
See [ADR-002](../architecture/decisions/002-server-database.md#initial-evidence)
for coverage and limits.

Use the [architecture checks](../architecture/overview.md#evidence-required-before-daily-use)
to plan further tests. Add verified build and test commands here as each
component becomes runnable.
