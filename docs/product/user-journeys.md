# User journeys

Use these synthetic scenarios to review the [feature catalog](feature-catalog.md).
After [first setup](#set-up-the-first-browser), taking breaks and noticing
a difference are independent ways to benefit from v0.2.0.
Try the default hold gesture first.
For the one-tap steps below, enable single tap in personal preferences
as described in [D-048](product-decisions.md#a2-feedback-on-ten-indicators).

## Set up the first browser

1. At home, check a single-use invitation. Save one [recovery document](../architecture/decisions/006-local-account-recovery.md#one-recovery-document)
   outside the browser. The account code resets the account password. The content
   key restores encrypted content. Keep both private.
2. Read one requested group from each part of the saved copy. Check the
   suggested [account time zone](domain-model.md#calendar-days-and-corrections)
   and choose a separate **Local password** to unlock this browser. Both answers are checked here,
   even offline. An empty, partial or incorrect answer leaves history
   locked. A save attempt creates neither a record nor a queued change.
3. Restart offline before verification. Discard the unfinished copy and
   repeat with the unused invitation at home. After verification, the
   protected setup survives a restart. No observation can be saved yet.
4. Finish registration and activation at home. If the registration reply
   was lost, try signing in first. Continue on this browser with the same
   local password. Reusing the invitation cannot create another account
   or grant. Another account's pending break remains unchanged.
5. Only completed activation gives the first browser full history. It
   grants no administrator rights. Save a short break offline. Only that
   explicit action appears as pending. The document check is never part
   of routine recording.

This [owner decision](product-decisions.md#first-browser-setup) covers
F-016 and F-017. Repeat with synthetic data during integrated validation.

## Pair a phone at home

1. A signed-in, authorized desktop offers a one-time QR code. Scan it
   with the phone. Set one local password. The phone needs no invitation
   to type, account name, account password or comparison to enter.
2. The phone waits. On the desktop, check that this is the intended phone
   and review the current settings and the exact midnight boundary in
   the account time zone. Decline an unexpected request. A
   cancelled, expired or reused code gives no new access. Existing devices
   and their pending edits stay unchanged.
3. Confirm with **Local password for Mood Observer on this desktop**.
   This is the password used to unlock the app in the desktop browser.
   The phone finishes automatically after verifying the current settings.
   It can record “Short break” even while
   eligible history is arriving. Earlier days remain private.

Use the [same terminology](product-decisions.md#pairing-a-phone-at-home)
for [QR approval](../agents/dev-env.md#qr-pairing) and
[pairing without a camera](../agents/dev-env.md#home-phone-pairing).
Continue with the
[integrated offline journey](../architecture/implementation-plan-v0.2.0.md#integrated-owner-check-after-b4).

## Sign in for sync after local unlock

1. Save a short break on the paired phone. Restart offline and enter
   **Local password** to see the pending break.
2. At home, keep the desktop closed. While the phone stays unlocked,
   **Sign in to sync** shows only **Account username** and **Account password**.
   **Back to Today** returns to the pending break without signing in.
   After signing in, **Sign in again** shows the same two fields.
3. Reject a different account or a different history for the same account.
   Leave both accounts' pending edits unchanged. After a manual lock or
   inactivity lock, require **Local password** again before showing records,
   even when a successful sign-in reply arrives late.

Repeat on the paired desktop under [D-053](product-decisions.md#signing-in-after-local-unlock).

## Change appearance on one device

1. Open setup in a fresh browser. **System** follows changes to the device's
   appearance. While filling in a form, use the sun or moon to switch in
   one action. The lake and controls change together. Keep the draft and
   focus. No records become accessible.
2. On the paired phone, unlock offline. **Today** shows the account date.
   Record a break with the question open. Choose **Dark** in settings and
   switch the system to light. The app stays dark. The question stays open,
   the signal stays hidden and the same break is pending.
3. Lock and restart offline. The lake appears in dark mode before unlock.
   Unlock and sync both devices at home. The desktop receives the break
   and keeps **Light**. Choose **System** on the phone to follow live
   changes again.

Under [D-055](product-decisions.md#lake-design-and-appearance), changing
appearance never queues an account edit or changes scoring. If the browser
cannot remember the choice, recording and unlock still work.

## Take more breaks without waiting for a warning

1. A user opens a desktop browser and configures “Short break” as a repeatable
   green indicator without installing software.
2. They choose the authorized phone for the daily prompt and sync the
   indicator at home. The next morning, away from home, the phone has
   internet but cannot reach the home server. They open the app, unlock
   locally and see the self-check.
   One tap records the break without answering, skipping or seeing a signal.
3. They reopen offline and unlock locally. The break is visible as pending.
   They take and record two further breaks. At home, with the desktop closed,
   they reopen the app, unlock and [sign in for sync](#sign-in-for-sync-after-local-unlock).
   All three breaks stay pending until confirmed. Sync twice, then close
   the phone app.
4. The desktop later shows exactly three breaks. Undo the middle break and
   sync with the phone offline. Next time the phone connects it shows only
   the first and third breaks. Another account's pending edit stays intact.
5. At review, the user recalls usually taking only one break on comparable
   days. The extra breaks were real, even though no color surprised them.

Ask what made it easier to act. If the person simply recorded existing breaks
more consistently, the evidence for behavior change remains inconclusive.
Check F-001 and F-002 first. Repeat with the prompt visible when F-015
is integrated. F-008 can come later.

### Find a favorite among ten indicators

Repeat the [A2 example](product-decisions.md#a2-feedback-on-ten-indicators)
on both layouts for F-001 and F-002.

1. With the optional check unanswered, find six events and four daily
   attributes. Mark a less-used event as a favorite. It moves to the
   front when editing ends. No observation appears.
2. With the default setting, a quick touch, a swipe and an interrupted
   hold leave the list unchanged. Hold and release the favorite twice.
   Two separate events appear.
3. Select two daily attributes. Deselect one and undo just the second
   event. The other selection and first event remain. No confirmation
   reveals the signal.
4. Enable single tap. Reopen offline and record the favorite in one tap.
   Changing the preference leaves all earlier observations intact.
5. Move a different event into daily attributes. Browse the fifth attribute
   by swipe or arrow. The event group stays in place. No entry changes.
6. While the phone is away, star an event on it. On the desktop, star
   a daily attribute. Each device still shows only its own changes.
   At home, sync the phone, desktop and phone again. Both favorites now
   appear first in their groups on both devices.
7. Remove the event star on the desktop. Sync both devices twice and
   reopen. The daily star remains. The observations and unanswered
   self-check are unchanged.

Ask whether holding prevented unintended entries and how easily the
user found a favorite.

## Notice a difference before it becomes routine

1. On the chosen device, the first opening of the day offers a self-check
   after unlock. The user can record a red indicator and several green ones.
   The signal stays hidden in the interface, save confirmations and screen
   reader announcements. Reopen offline without answering. The user can
   still answer or explicitly skip. Neither happens automatically.
2. They choose green as their impression. The app shows both perspectives
   and names the indicator that makes the result red. Reopening on the same
   device that day preserves the comparison without asking again.
3. The user considers the difference. They can correct an entry or leave
   both perspectives intact. No response or action is required.
4. On another day they skip the check. The same observations produce the
   same result. Reopening offline that day does not ask again. No guessed
   self-assessment appears in their history.
5. Repeat with no entries yet. Answering reveals an unknown result. A later
   break changes the live signal to green. The earlier comparison still
   shows unknown. On the next day, disable automatic prompts. Recording
   remains one tap. The result still waits for an answer or explicit skip.

Ask whether the difference prompted useful reflection. Never optimize for
the number of red results or disagreements. Covers F-003 and F-015.

### Compare two impressions after sync

1. On the offline phone, record a green break and give a yellow impression.
   The result at check-in is provisional green. Note the sample time.
2. Before the phone syncs, record a red indicator on the desktop and give
   a green impression. The result at check-in is red.
3. Sync the desktop first and the phone last. Repeat sync on both devices.
   The live signal is red. Both layouts show the later desktop check-in
   above the earlier phone check-in. Each row keeps its original time,
   device, impression, signal, explanation and provisional status.
4. Undo the red entry and sync again. The live signal turns green.
   Reopen either device. The two comparisons remain unchanged. Repeat
   with the other sync order and check that a new day starts empty.

Use [D-051](product-decisions.md#comparing-independent-impressions) for
F-003 and F-015. Ask which result the user saw when they gave each impression.

## Choose where to offer the self-check

1. Choose the desktop for automatic prompts. Sync both devices at home.
   Disconnect the phone before opening the desktop app the next morning.
2. Answer the desktop prompt. Open the phone away from home. It shows
   neither an automatic prompt nor a result. The phone offers a manual
   check or an explicit skip. Recording remains one tap away.
3. Return home and sync twice. The desktop comparison appears once on
   the authorized phone. Reopening either device leaves the comparison intact.
4. On another day, explicitly skip on the offline phone. No impression is
   invented. The desktop can show the result once it receives today's skip.
   Repeat with a manual check open as a decision arrives. The check stays
   open and the result hidden until the user answers or skips. Verify that
   the impression never changes the calculation.
5. Choose the phone instead and sync both devices. On the next account day
   only the phone prompts. Neither device gains new access to history.
   Disabling the prompt stops automatic offers on both after sync.

The choice affects only this account's prompt. It gives the selected device
no authority over synchronization, recovery or approvals. Covers F-015.

### Switch while the phone is offline

1. Choose the phone for daily prompts and sync both devices. Take the phone
   offline. On a new day, open the desktop before answering or skipping.
2. Select the desktop and save. The question appears immediately with a
   notice that the phone may still ask until it syncs. Record a break.
   The question stays open and the daily signal stays hidden.
3. Sync the desktop twice. The notice remains. Open the disconnected phone
   for the first time that day. It can still ask under its previous setting.
4. Sync the phone at home. It stops prompting automatically. Sync the desktop
   again. The notice disappears. Only the desktop asks on the next day.
5. Repeat with an answer or skip already known on the desktop. Switching
   preserves today's decision. A manual check in progress stays available.

Verify [D-050](product-decisions.md#switching-the-daily-prompt) in both
directions, including a switch back before the previous sync is confirmed.

## Move to a new phone

An existing authorized device approves the new phone. If it is unavailable,
the user can use their saved recovery material. Test that account access
alone does not reveal prior content. If all recovery paths are lost, explain
the consequences before offering a separately confirmed fresh start. Covers
F-016 through F-018.

## Recover after losing all trusted device state

1. The user loses every trusted device but retains the recovery document.
   The service returns a device list from before a phone was revoked.
   Signing in alone reveals no observations.
2. The user explicitly chooses recovery after total loss, reauthenticates
   and uses the matching content key locally. Explain that some records
   may be missing. Restore available history on a fresh enrollment.
3. Record a break. No previous identity can open that new revision,
   even with a copy from the service. When a laptop returns, enroll it
   again and approve it before delivering new content. Keep pending work
   separate until the user confirms import.
4. Repeat with an incorrect key or an interruption. Preserve the existing
   history. A password reset or a history upgrade on a still-trusted
   device leaves its peers in place. Covers F-016 through F-018.

## Record offline during a time zone change

At 22:30 UTC on March 31, 2026, a phone using Berlin shows April 1.
The user has switched the account to New York on a laptop, where the day
is March 31. Record offline on the phone. Reconnect and retry. The event
stays on April 1 and the next capture uses the verified new zone.
Offer a move to March 31 only with access to both days. Check both daily
signals after a confirmed move. A phone authorized from April 1 cannot
make that move. Covers F-018, F-002 and F-003.

## Request access to earlier observations

1. A user records a red indicator in the morning and authorizes a new
   phone at noon. The phone verifies the full current configuration.
   Delay the morning key. Yesterday stays unavailable, even if yesterday's
   records arrive later.
2. The user records a green break in one tap. After the optional self-check,
   the phone shows provisional green. A laptop with access supplies the
   key while the writer stays offline. The [live result](domain-model.md#daily-signal)
   becomes red. A saved comparison still shows provisional green. The
   following day the phone retains both observations.
3. The user requests full history. A laptop with full access approves the
   request for this phone. Earlier observations become available. Verify
   that a different limited device still has its original boundary.
4. Repeat without the laptop. The user reauthenticates and uses the
   content recovery key locally to regain full access. A password reset
   alone leaves earlier observations locked. Covers F-017, F-018, F-003 and F-015.

## Find a revoked phone

A phone has one unsynced break. A second break reached the server but
its acknowledgment was lost. The user revokes the missing phone from a
laptop. A tablet stays offline and shows as pending on the laptop until
it confirms the key change. When the phone is found, its pending changes
stay local. After [enrolling it again](../architecture/decisions/007-device-revocation.md#recovering-pending-changes-from-a-revoked-device),
the user can decline or explicitly confirm import. Confirming brings the
total to two breaks, even after a retry. Covers F-017 and F-018.

## Review a device conflict

A laptop revokes a phone while the phone approves a tablet. The user
sees the conflict in their personal security log. The phone stays revoked
and the tablet needs fresh approval from a still-authorized device.
If the conflict remains unresolved, the user can record a break locally,
review its effect and investigate the conflict. The app explains why the
edit is pending and new device approvals are paused. Check that a second
account sees neither the event nor the notice. Covers F-017, F-018 and F-023.

## Act on a suggestion later

On yellow, the app offers a user-defined stretch. Completing it records the
linked indicator once. Another stretch can be recorded later. Dismissing it
creates no entry and no debt. The user can still log directly. Covers F-008.

## Choose lock-screen actions

1. A user configures “Short break” and “Stretch”. Both work on an unlocked
   phone without a separate app unlock. Neither can record while locked yet.
2. They allow only “Short break” on the lock screen. On a device that supports
   this, they can log a break while locked. “Stretch” still requires unlocking.
   The confirmation reveals no daily signal, history or self-check.
3. They add a third action. It starts with the default restriction.
4. They revoke lock-screen access for “Short break” and lock the phone again.
   Even a previously displayed action must now require unlocking before it
   can record. Cancelling the unlock leaves the event count unchanged.

Repeat offline and with a different account on the same phone. Covers F-021
and interactive reminders where available.

## Reflect on a trusted observation later

A contributor with permission to submit observations flags a red sign while
the user's own result is green. Both remain visible. A critical alert survives
a switch to Zen mode. The contributor cannot see the user's history without
a separate grant. Covers F-010 through F-013 and F-020.
