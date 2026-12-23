# User journeys

Use these synthetic scenarios to review the [feature catalog](feature-catalog.md).
The first two journeys represent independent ways to benefit from v0.2.0.
For both, first save the [recovery document](../architecture/decisions/006-local-account-recovery.md#one-recovery-document)
and enter the requested parts of both secrets. Verify them locally before
recording the first personal observation. Routine entries keep their
one-tap flow.

## Take more breaks without waiting for a warning

1. A user opens a desktop browser and configures “Short break” as a repeatable
   green indicator without installing software.
2. They sync the indicator to their authorized phone before going offline.
   During a break between tasks they record it with one tap on the phone.
   No check-in or written explanation is required.
3. They take two further breaks on their own initiative. With the desktop
   browser closed, they sync the phone and close the app. Later the desktop
   browser receives all three events. A correction made and synced there
   reaches the phone when it next connects, even with the desktop offline.
4. At review, the user recalls usually taking only one break on comparable
   days. The extra breaks were real, even though no color surprised them.

Ask what made it easier to act. If the person simply recorded existing breaks
more consistently, the evidence for behavior change remains inconclusive.
This journey requires F-001 and F-002. F-008 can come later.

## Notice a difference before it becomes routine

1. A user has recorded a red indicator and several green ones.
2. Before revealing the result, they optionally select green as their current
   impression. The app shows both perspectives and explains the red result.
3. The user considers the difference. They can correct an entry or leave
   both perspectives intact. No response or action is required.
4. On another day they skip the check. The same observations produce the
   same result. No guessed self-assessment appears in their history.

Ask whether the difference prompted useful reflection. Never optimize for
the number of red results or disagreements. Covers F-003 and F-015.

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
