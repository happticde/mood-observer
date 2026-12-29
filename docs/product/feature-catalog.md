# Feature catalog

Part of the [approved product scope](product-spec.md). Identifiers stay stable when
targets change. Each row describes a user benefit and an observable check.
Dates and delivery commitments remain open. See the [roadmap](roadmap.md).

## Foundation and first daily use

| ID | Capability | Target | Acceptance example | Depends on |
| --- | --- | --- | --- | --- |
| F-016 | Private accounts on a self-hosted instance | v0.1.0 | Local accounts work by default without an external provider. A second account cannot read, change or receive the first account's records through interactive or background operations. Verify the [database isolation tests](../architecture/decisions/002-server-database.md#acceptance-evidence-for-v010). | None |
| F-017 | End-to-end encryption and recovery | v0.1.0 | Before the [first save](user-journeys.md#set-up-the-first-browser), verify both parts locally and activate the first browser. Operator access to storage, backups and logs reveals no content. A revoked device cannot read content encrypted with the replacement key. Test [withheld revocation and rollback](../architecture/decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation), [recovery after total loss](user-journeys.md#recover-after-losing-all-trusted-device-state) and an explicitly confirmed fresh start separately. | F-016 |
| F-018 | Offline recording and device sync | v0.1.0 | For v0.2.0, [pair the phone](user-journeys.md#pair-a-phone-at-home) with one scan and one local password on the phone. The approval prompt identifies the local password for Mood Observer on the desktop. Record offline. After local unlock, [sign in for sync](user-journeys.md#sign-in-for-sync-after-local-unlock) with only the account username and account password. Reconnect twice and close the app. Open the other device later. It receives each uploaded event once. Repeat in reverse without overlapping sessions and [across a zone change](user-journeys.md#record-offline-during-a-time-zone-change). | F-017 |
| F-023 | Personal security log and notices | Unscheduled | Review a [device conflict](user-journeys.md#review-a-device-conflict). Important changes appear on reachable authorized devices for the affected account. Entries and notices contain no observations or secrets. | F-016, F-017 |
| F-001 | Personal indicators | v0.2.0 | Create and edit a color and mode. [Browse each group independently](user-journeys.md#find-a-favorite-among-ten-indicators). After home sync, both devices show the same favorites first, including changes made offline. Past observations retain their original meaning. | F-017, F-018 |
| F-002 | Quick capture and correction | v0.2.0 | Hold to record by default. A brief touch leaves the list unchanged. Record seven breaks offline away from home, undo one and see six on both devices after syncing at home. A daily attribute toggles instead. Enable single tap and verify the [speed target](product-spec.md#first-daily-use) on phone and desktop. After a [zone change](user-journeys.md#record-offline-during-a-time-zone-change), keep the assigned day until a device with access to both days explicitly moves the event. | F-001, F-018 |
| F-003 | Explainable daily signal | v0.2.0 | Match every row of the [daily rules](domain-model.md#daily-signal) and name the determining indicators. Recompute a [provisional result](user-journeys.md#request-access-to-earlier-observations) when the missing entry arrives. | F-002 |
| F-015 | Optional self-check | v0.2.0 | On [first opening each day](user-journeys.md#notice-a-difference-before-it-becomes-routine), offer a skippable prompt on the chosen device. [Switch immediately and warn about the offline device](user-journeys.md#switch-while-the-phone-is-offline). Allow [manual access elsewhere](user-journeys.md#choose-where-to-offer-the-self-check), even offline. [Hide the signal](product-decisions.md#when-to-show-the-daily-signal) until today's answer or explicit skip, even with prompts off. [List independent impressions](user-journeys.md#compare-two-impressions-after-sync) newest first with their original results. Keep scoring and quick capture intact. | F-003 |

## Later increments

| ID | Capability | Proposed target | Acceptance example | Depends on |
| --- | --- | --- | --- | --- |
| F-004 | Monthly and yearly views | v0.3.0 | Show all three periods independently. A green day can coexist with longer-term strain. | F-005 |
| F-005 | Load and recovery | v0.3.0 | Distinguish concentrated strain from separated red days and account for repeated breaks under the [domain rules](domain-model.md). | F-003 |
| F-006 | History | v0.3.0 | Inspect the dates, gaps and reasons behind a trend. | F-003 |
| F-007 | Missing entry warnings | v0.4.0 | Clearly distinguish a missing entry warning from observed red. | F-003 |
| F-008 | Personal recommendations | v0.4.0 | Confirming a linked action records one event. Dismissal carries no penalty. | F-002, F-003 |
| F-019 | Optional reminders | v0.4.0 | Respect per-category choices, quiet hours, snooze and device coordination. Keep personal content out of push payloads. | F-018, F-008 |
| F-020 | Zen mode | v0.5.0 | Switch manually by default. Allow an optional threshold, retain critical notices and keep all functions reachable. | F-003 |
| F-021 | Mobile capture outside the app | Later, Android first | Record a configured break offline from a widget or quick action. Two intentional taps count twice. Retrying one action counts once. Verify [individual lock-screen permissions](user-journeys.md#choose-lock-screen-actions) on each supported entry point, including interactive reminders when F-019 is available. | F-002 |
| F-022 | Optional OpenID Connect sign-in | Unscheduled | An operator can enable external sign-in. Verify [identity separation and device approval](../architecture/decisions/004-account-sign-in.md#planned-verification) with synthetic accounts. | F-016, F-017 |
| F-009 | Alternative assessment methods | Later | Recalculate the same history under a named version while preserving earlier results and the red safety rule. | F-005, F-006 |
| F-010 | Trusted people | v1.x | Invite and revoke a person without implicitly sharing any history. | F-017 |
| F-012 | Selective access | v1.x | Grant observation submission separately from reading selected content. Revocation prevents future access to new content. | F-010 |
| F-011 | External observations | v1.x | Show the contributor and keep their input distinct from the user's record. | F-012 |
| F-013 | Conflicting perspectives | v1.x | Display a prominent unresolved discrepancy in both standard and Zen modes. | F-011, F-020 |
| F-014 | Explore action patterns | Optional | Show recorded actions alongside later changes without claiming causation. | F-006, F-008 |

## Checks across features

Use synthetic accounts and records for verification. Check offline behavior,
cross-account isolation, encrypted synchronization and accessible interaction
whenever affected. A result must be understandable without color. Keep advanced
options out of the default recording path.
