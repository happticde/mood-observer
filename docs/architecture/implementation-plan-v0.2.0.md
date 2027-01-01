# v0.2.0 implementation plan

**First full [AI Development Lifecycle (AIDLC) pilot](../product/product-decisions.md#first-full-aidlc-pilot).** Follow one break
from [the owner's intent](../product/product-decisions.md#first-use-at-home-and-away)
to a working change and back to the next product decision. The owner wants
to record a break away from home, sync on return and reflect without
pressure. Test [one-tap capture](../product/product-decisions.md#a2-feedback-on-ten-indicators)
with the preference enabled. Evaluate the usefulness of the app and the
development process separately.

We adapt the [Appsfactory whitepaper](https://www.appsfactory.de/en/our-cases/aidlc-whitepaper)
to a private project. One person makes the decisions for product,
engineering and operations. Each required check has its own verdict so
the owner can see exactly what blocks delivery. Private feedback takes
the place of automatic usage reporting.

## Owner decisions

One owner takes the three [pilot roles](../../AGENTS.md#learning-and-applying-the-aidlc).
Agents prepare evidence and handle routine choices. Use existing issue
sections and links for each decision, its evidence and the next action.
Quality assurance (QA) checks the owner's example. Continuous integration
(CI) runs the repeatable checks on GitHub.

| Decision | Evidence for the owner | If the evidence falls short |
| --- | --- | --- |
| Product validation | Try the [interactive prototype](#first-product-check) on phone and desktop. Confirm the flow and which choices remain open. | Revise the journey and repeat the affected interaction before building it. CI can proceed. |
| Engineering validation | Review each change against its acceptance example, QA findings and [checks](#checks-before-and-after-merge). The owner decides whether to merge. | Fix the failing case, preserve a regression test and repeat the review on the corrected revision. |
| [Integrated check after B4](#integrated-owner-check-after-b4) | Try setup, offline recording and home sync together. Explain what is pending and what reached the desktop. | Record the gap in B4. Repeat the affected path before relying on it in later work. |
| Customer validation | As the user, repeat the same tasks on the integrated app with synthetic data. Judge whether recording, pending changes and the explanation are understandable. | Distinguish a defect from an unsuitable interaction. Revisit the test or the product decision accordingly. |
| Operations and personal use | Review the [home rehearsal and remaining evidence](#home-operation-and-personal-use). Decide separately on operation, personal data and publication. | Keep unverified uses on hold. Continue safe rehearsals and record the missing evidence. |
| Pilot review | After use, decide what to keep or change in the product and in the workflow. | If evidence is inconclusive, name the next example to try. Keep private details out of the report. |

## First product check

Build a small interactive prototype with synthetic examples **before the
integrated interface**. Simulate the connection, storage, account and clock.
Use a phone layout and a desktop browser. Let the owner try the tasks
without step-by-step coaching. Record where they hesitate and their decision
to keep or change the interaction. A prototype cannot establish durability,
real timing, device access or recovery.

1. On desktop, set up “Short break” as a repeatable green indicator.
   Choose the phone for the first daily prompt and simulate sync at home.
   Open the app away from home. Record a break before answering. Did the
   prompt get in the way? Reopen offline. Can the owner see what was saved
   and what still needs syncing without seeing the daily signal?
2. Try answering, skipping and disabling the prompt. Re-enable it, select
   desktop and simulate sync. On the disconnected phone, start a manual
   check. Recording stays available on both. Follow [D-044 through D-046](../product/product-decisions.md#first-use-at-home-and-away).
3. Simulate returning home. Show the difference between a pending and
   confirmed break. Let the owner correct one entry without disturbing
   another. Compare a green impression with an explained red result.
4. For each change, update the [journey](../product/user-journeys.md),
   [feature](../product/feature-catalog.md#foundation-and-first-daily-use)
   and decision where affected. Carry the accepted example into QA and
   [repeat it on the integrated app](#candidate-and-customer-validation).

### Decisions to test before implementation

The owner chose [when to show the daily signal](../product/product-decisions.md#when-to-show-the-daily-signal)
in A2. Repeat that interaction on both layouts, including confirmations,
automated checks of announcement text, reopening and a new account day. Never
prefill today's impression from yesterday.

The owner chose [immediate activation with a notice](../product/product-decisions.md#switching-the-daily-prompt)
when the previous device is offline. Repeat the [switch](../product/user-journeys.md#switch-while-the-phone-is-offline)
before and after both devices sync. Keep manual checks and recording
available throughout.

The owner chose [one list, newest first](../product/product-decisions.md#comparing-independent-impressions)
for [two independent impressions](../product/user-journeys.md#compare-two-impressions-after-sync).
Check the time, device and original result of each check-in after sync.

The owner [accepted both prototype journeys in A2](https://github.com/happticde/mood-observer/issues/69#issuecomment-8143047702).
Use the [offline break and correction](../product/user-journeys.md#take-more-breaks-without-waiting-for-a-warning)
as the first example for the [pilot review](#development-process).
Repeat both journeys for [integrated validation](#owner-validation-on-the-integrated-app).

The owner separately accepted [first browser setup](../product/product-decisions.md#first-browser-setup)
in B1. Repeat the [setup journey](../product/user-journeys.md#set-up-the-first-browser)
with the integrated client. Check the locked state through an offline
restart and a lost registration or activation reply.

## Work packages

The [v0.2.0 milestone](https://github.com/happticde/mood-observer/milestone/2)
covers the original 18 delivery issues, corrections, the
[six design changes](#lake-design-after-the-fifth-candidate), final acceptance
and preparation for manual publication. Use the [project](https://github.com/orgs/happticde/projects/3)
for live status and order. Keep [one implementation issue active](../../AGENTS.md#standard-aidlc-workflow).
A1 starts engineering. A2 starts product validation independently. Only
the interactions affected by an open decision need to wait for it.

| Issue | Requires | Acceptance example |
| --- | --- | --- |
| [A1 #68](https://github.com/happticde/mood-observer/issues/68) Fast checks | None | Run the [same commands](../agents/dev-env.md#fast-checks-for-continuous-integration) locally and on GitHub (D-043). Show a controlled failure and its correction on a pull request. Verify the merge run separately. |
| [A2 #69](https://github.com/happticde/mood-observer/issues/69) Prototype | None | Try the [two journeys](#first-product-check) with the owner under D-044 through D-047. Record accepted behavior, changes and open questions. |
| [A3 #70](https://github.com/happticde/mood-observer/issues/70) Home test instance | A1 | Both devices reach the isolated test instance. The prepared client reopens when the service stops. Draft the [home runbook](#home-operation-and-personal-use). |
| [A4 #91](https://github.com/happticde/mood-observer/issues/91) Two-device regression | A3 | Run the [same check](../agents/dev-env.md#desktop-and-android-together) with desktop Chrome and an Android emulator in CI and with a physical test phone locally. After a cold restart, both browsers reject a different instance and reach the original twice. |
| [B1 #71](https://github.com/happticde/mood-observer/issues/71) First enrollment | A2, A3, A4 | Review setup separately with the owner. Use a synthetic invitation and recovery document. Verify parts of both secrets locally. Incomplete verification blocks the first save, even offline. |
| [B2 #72](https://github.com/happticde/mood-observer/issues/72) Offline unlock | B1 | Restart locked without the service. Only a successful local unlock reveals the encrypted records. Failed unlocks preserve both accounts' queues. |
| [B3 #73](https://github.com/happticde/mood-observer/issues/73) Phone pairing | B2 | Pair the authorized phone. Check the configuration and history boundary. An unapproved device sees no records. |
| [B4 #74](https://github.com/happticde/mood-observer/issues/74) Home sync | B3 | Record a preconfigured break offline. Restart, sign in at home and retry after a lost reply with the desktop closed. Its ordinary list later shows the break once. Then run the [integrated owner check](#integrated-owner-check-after-b4). |
| [C1 #75](https://github.com/happticde/mood-observer/issues/75) Indicators (F-001) | B4 | Change a repeatable green break's color and mode on desktop while the phone is away. Sync the new settings without changing earlier records. |
| [C2 #76](https://github.com/happticde/mood-observer/issues/76) Capture and undo (F-002) | C1 | Time capture on both devices. Seven taps, one targeted undo and repeated sync leave six events. A daily selection toggles. A failed save shows no success. |
| [C3 #77](https://github.com/happticde/mood-observer/issues/77) Day correction (F-002) | C2 | Keep the day assigned offline. Only a device with access to both days can [move the record](../product/user-journeys.md#record-offline-during-a-time-zone-change). |
| [C4 #78](https://github.com/happticde/mood-observer/issues/78) Daily signal (F-003) | C3 | Explain [all four results](../product/domain-model.md#daily-signal) offline with text and symbols. Recompute both corrected days. A late red entry can replace provisional green. |
| [C5 #79](https://github.com/happticde/mood-observer/issues/79) Manual self-check (F-015) | C4 | Answer, skip or record while undecided. Scoring stays unchanged. After a late red entry the [saved comparison](../product/user-journeys.md#request-access-to-earlier-observations) still shows provisional green. |
| [C6 #80](https://github.com/happticde/mood-observer/issues/80) Independent impressions (F-015) | C5 | Sync two offline answers twice. Verify the [newest-first list](../product/product-decisions.md#comparing-independent-impressions) and both original results after a correction. |
| [C7 #81](https://github.com/happticde/mood-observer/issues/81) Daily prompt (F-015) | C6 | Verify [first opening and manual access elsewhere](../product/user-journeys.md#choose-where-to-offer-the-self-check), skipping, disabling and capture time with the prompt visible. |
| [C8 #82](https://github.com/happticde/mood-observer/issues/82) Device change (F-015) | C7 | Switch while the old device is offline. Check the agreed handover before and after sync. Repeat C6 with one automatic and one manual answer. Preserve access rights and the other account's settings. |
| [D1 #83](https://github.com/happticde/mood-observer/issues/83) Home rehearsal | C8 | On disposable copies, verify an update, interrupted update, rollback and restore. Check readable records, pending edits and account isolation afterwards. |
| [A5 #109](https://github.com/happticde/mood-observer/issues/109) Parallel device checks | A4, D1 | Split the [paired suite](../agents/dev-env.md#desktop-and-android-together) across two isolated emulator jobs. Verify the complete original sequence and cleanup. Keep the physical run intact. |

For A3 and B1 through B4, use the [accepted architecture](overview.md#client-strategy)
and connect real enrollment, encrypted local storage and authenticated sync
in one flow. Check [local unlock without a server session](security-architecture.md#account-and-local-unlock).
After rejected sign-in, edits stay protected and pending until verified sync.
Name all simulations, including any test encryption provider. Separate
fixture runs cannot establish this journey.

### Integrated owner check after B4

After verifying the [B4 merge](https://github.com/happticde/mood-observer/issues/74),
offer the owner the same integrated build on a desktop browser and an
authorized physical Android phone. Use disposable profiles, synthetic
accounts and an isolated service. Prepare a repeatable “Short break”
indicator. Let the owner try the task without step-by-step coaching.

1. Follow [first setup](../product/user-journeys.md#set-up-the-first-browser)
   through activation on desktop. Stop before saving a break.
   Pair the phone, confirm both lists are empty and close the desktop browser.
2. Record a break on the phone away from home. Fully close the app and
   restart offline. Confirm that it starts locked. Unlock locally and
   identify the pending break.
3. Sign in and sync at home with the desktop still closed. Close the
   phone app. Reopen the desktop browser, unlock and sync. Find exactly
   one break on the correct day in the ordinary list. Ask the owner how
   they distinguished a local save, pending sync and confirmed delivery.

Link the technical evidence for recording without a network and with
internet but no route home. Include rejected sign-in, a lost reply and
retries, device access and account isolation. Keep fault injection in
the test fixture. A connection check alone cannot prove delivery.

In **#74**, record the merged revision, devices, simulations and observed
result. Ask the owner what worked, what was unclear and whether to keep
or change the flow. Record their verdict separately from technical checks.
If the owner requests a change, revise the journey or fix the defect with
a regression and repeat the affected steps. If the check or verdict is
pending, name the blocker and next action. Only dependent work waits.
Link this record from [R1 #67](https://github.com/happticde/mood-observer/issues/67).
The [full owner validation](#owner-validation-on-the-integrated-app)
still covers both journeys on the release candidate, including corrections,
the daily signal and the optional self-check.

### Lake design after the fifth candidate

The [owner trial](https://github.com/happticde/mood-observer/issues/67#issuecomment-8261652963)
exposed a gap between the prototype and the integrated screens that the
interaction checks missed. Under [D-055](../product/product-decisions.md#lake-design-and-appearance),
compare the same synthetic states with the [reviewed example](../../prototype/lake-design/README.md)
at 1280 × 890, 390 × 844 and 320 × 640 in both palettes. Keep the A2
interaction checks and add visual regression checks to the integrated app.

| Issue | Requires | Acceptance example |
| --- | --- | --- |
| [UI1 #122](https://github.com/happticde/mood-observer/issues/122) Shared design | A2–A5 | [Change appearance](../product/user-journeys.md#change-appearance-on-one-device) before and after unlock. Reopen offline with the same choice. Verify the checks reject a narrow desktop layout and a broken dark palette. |
| [UI2 #123](https://github.com/happticde/mood-observer/issues/123) Today | UI1 | Record a favorite with the question visible. Edit indicators in settings without recording. |
| [UI3 #124](https://github.com/happticde/mood-observer/issues/124) Self-check | UI1, UI2 | Answer or skip to reveal the live signal. A late entry leaves the saved comparison intact. |
| [UI4 #125](https://github.com/happticde/mood-observer/issues/125) Sync and history | UI1, UI2 | Distinguish pending from confirmed breaks. Undo the middle break and check both devices and the signal with UI3. |
| [UI5 #126](https://github.com/happticde/mood-observer/issues/126) Setup and unlock | UI1, UI2 | Set up the first browser separately. Return offline through local unlock directly to Today. |
| [UI6 #127](https://github.com/happticde/mood-observer/issues/127) Pairing and sign-in | UI1, UI4, UI5 | Pair Android with explicit desktop approval. Sign in separately for sync without repeating local unlock. |

### Acceptance and follow-up

| Issue | Requires | Outcome |
| --- | --- | --- |
| [R1 #67](https://github.com/happticde/mood-observer/issues/67) Final acceptance | A1–A5, B1–B4, C1–C8, D1, UI1–UI6 | Repeat full acceptance with all changes together on [one candidate](#candidate-and-customer-validation). Record technical results and the owner's usability verdict separately. |
| [R2 #84](https://github.com/happticde/mood-observer/issues/84) Manual release | R1 | Prepare the workflow for the accepted source and report. The owner decides whether to publish. |
| [P1 #85](https://github.com/happticde/mood-observer/issues/85) Personal use | D1 | Review the [independent security assessment and operating evidence](#home-operation-and-personal-use). Obtain separate owner decisions for home operation and personal data. |
| [P2 #86](https://github.com/happticde/mood-observer/issues/86) Pilot review | P1 | After roughly two weeks of private use, [review product and process separately](#learning-from-the-pilot). Choose a concrete check for the next iteration. |

P1 and P2 stay outside the release milestone. Publication can proceed
independently of private use and the pilot review. Start collecting process
evidence with the first accepted example.

## Checks before and after merge

Apply *Checks by Design* to each change. QA derives a visible result and
an unchanged state before implementation. A separate reviewer checks the
diff against the original journey. Run the [affected checks](../agents/dev-env.md#choosing-checks)
locally. [Match every local check to GitHub Actions](../agents/dev-env.md#matching-local-checks-to-github-actions)
in the issue, including checks added during review. Keep CI checks read-only.

| When | Evidence to require |
| --- | --- |
| First workflow | Use [two distinct taps with one timestamp](../../tests/devices/check_offline.mjs). Both count. Undo the first and replay both. Only the second survives. In a disposable copy, make the two taps collapse into one. Show the failed check and the corrected green run. Keep the fault out of the merge. |
| Every change once CI exists | Keep the fast suite and desktop checks. Require both parallel jobs for the [two-device check](../agents/dev-env.md#desktop-and-android-together). For documentation, check links, anchors, identifiers, dependencies, task form and whitespace. Record the revision and links to the runs. |
| Client or service changes | Add builds and affected regression tests with the component. Report test coverage and untested behavior for changed paths. Check dependency changes for known advisories. Run [database isolation](../agents/dev-env.md#pooled-account-isolation) on disposable services for affected data paths. |
| Integrated interface | Automate a browser journey through restart and delivery. Assert the reader's visible list. An empty queue missed [a delivery defect](https://github.com/happticde/mood-observer/issues/45). Keep existing automated accessibility checks. |

Under [D-054](../product/product-decisions.md#accessibility-priority),
manual accessibility checks are outside the merge and release requirements
for v0.2.0. Keep the integrated owner trial and device checks in scope.

Before recommending merge, require passing applicable checks, resolved
blocking findings and an independent review of product changes. Resolve
automation gaps or document why a check must stay local. Keep every
required hosted check in force. Verify the merged tree, run uncovered checks
and test related fixes together before marking work Done. Report which
requirements GitHub actually enforces. Keep branch settings separate.

## Candidate and customer validation

### Technical release acceptance

Confirm the required merges and the agreed scope in R1. Review all changes
since the [v0.1.0 tag](https://github.com/happticde/mood-observer/releases/tag/v0.1.0).
Run the full agreed checks and both [first-use journeys](../product/user-journeys.md)
on one reviewed commit on `main`. Use synthetic data and isolated services.
Report results separately for a desktop browser (disposable profile, no
installation) and an authorized physical Android device. Record emulator
results separately. The physical phone check remains required.

| Criterion | Passing result |
| --- | --- |
| Lake design | Compare [UI1–UI6](#lake-design-after-the-fifth-candidate) on desktop and Android in both palettes. Check separate setup, pairing, returning unlock, capture with the question open, pending and confirmed entries, and the saved comparison beside the live signal. System and manual choices stay local. |
| Quality | All required [automated checks](#checks-before-and-after-merge) and combined regression tests pass. Independent reviews are complete and all blocking findings are resolved. |
| Quick capture (F-001, F-002) | In the open app, one tap or click saves a configured break locally in [under five seconds](../product/product-spec.md#first-daily-use) on both devices, online and offline, including with the prompt visible. The self-check stays unanswered. The owner [deferred](https://github.com/happticde/mood-observer/issues/67#issuecomment-8237659573) the separate [closed-app baseline](overview.md#one-recording-flow) beyond v0.2.0. |
| Offline recording and sync (F-018) | Record three breaks on the phone away from home. Try once without a network and repeat with internet access but no route to the home server. In each run, all three breaks remain visible as pending after an offline restart. At home, sign in again and sync twice with the desktop closed. Close the phone app. The ordinary desktop list later shows each break exactly once. |
| Corrections and failures (F-002, F-018) | Undo the middle break on desktop while the phone is offline. After sync both devices show only the first and third breaks. If the browser denies [persistent storage](overview.md#what-must-work-when-the-server-is-unavailable), the app explains that clearing site data can erase pending edits. A failed save shows no success. After session expiry, pending edits stay protected until sync succeeds. Retries leave another account's pending edit unchanged. |
| Daily signal (F-003) | [All four results](../product/domain-model.md#daily-signal) match the rules offline. Text and symbols explain the result. A late red entry changes the live signal but the saved comparison still shows the original provisional green. |
| Optional self-check (F-015) | After sync, only the [chosen device](../product/user-journeys.md#choose-where-to-offer-the-self-check) prompts on first opening after unlock each day in the account's time zone. Manual checks work elsewhere offline. Skipping stops the prompt for that day. Disabling it stops automatic prompts on both devices after sync. Neither action nor an answer changes scoring or quick capture. |

Record each result against the candidate in R1. Identify
failures, skips, simulations and remaining blockers. Hold the release until
all required checks pass. Repeat full acceptance if the candidate changes.

### Owner validation on the integrated app

The owner repeats the [prototype tasks](#first-product-check) on the same
candidate with synthetic data and without coaching. Can they record a break,
distinguish pending from confirmed changes, correct one entry without
disturbing another and explain why a green impression can accompany a red
signal? Record the owner's verdict separately from the technical results.
Repeat the affected journey after a change.

## Home operation and personal use

Technical acceptance grants no permission to deploy, use personal data or
publish. Before personal use, verify the following with synthetic data.

- **Home rehearsal.** Follow a short runbook on an authorized isolated
  instance. Set up, start, back up and update the service. Interrupt an
  update on a test copy, roll back and restore. Verify service availability
  and sync errors without collecting personal content.
- **Recovery.** The ordinary list shows the confirmed break once. An unsent
  edit remains on its original device, excluded content stays hidden and
  another account's draft is unchanged. Record what a server backup cannot
  restore and what the owner must do next.
- **Protection.** Complete the [outstanding checks](security-architecture.md#evidence-still-required)
  for end-to-end encryption, account isolation, device access and recovery
  on real clients, including an independent security assessment of the
  deployed system.
- **Owner approval.** Clarify [who publishes the client and runs the service](security-architecture.md#trust-and-deployment).
  Review the remaining risks with the owner. Obtain separate, explicit
  decisions on home operation and use of personal data. Until both are
  approved, continue with synthetic data and report everyday benefit as unknown.

If sync fails during use, keep pending edits on their devices. Reproduce
the failure with synthetic records before sharing a report. Feed the
reproduction into regression tests and update the runbook after recovery.

Publication belongs to the owner. The [existing workflow](../agents/dev-env.md#publishing-an-accepted-release)
targets v0.1.0. Prepare a separate reviewed update against the exact
accepted source and report before any new publication. A release can be
verified while the pilot review is still open.

## Learning from the pilot

At release handoff, keep the link to [P2](https://github.com/happticde/mood-observer/issues/86)
in the R1 acceptance report. Keep P2 open across publication.
The owner triggers the review after
[roughly two weeks of private use](../product/product-spec.md#what-counts-as-success).
Keep personal observations and private usage dates off the board. No
automatic usage reporting.

### Product outcomes

Ask the owner to compare similar days and recall a concrete example.

- Did I take more breaks on my own initiative?
- Did a difference between my impression and the daily signal help me reflect?
- How much effort or pressure did the app add?

Either of the first two outcomes can establish benefit on its own. More
entries alone prove neither. Accept an inconclusive outcome.

### Development process

For each task, the Product agent starts a short record in the issue's
**Handoff**. Link the accepted example and **Verification**. Update the
record when a correction or defect arises, at review and after merge.
Use `pending` for a future event, `unknown` for missing evidence and
`not applicable` for a measure outside the task. Record zero only when
the evidence supports it.
Keep the same example across tasks until the owner can try it.

| Question | How to answer it |
| --- | --- |
| How long until a usable feature? | Link the dated acceptance of the example and the first integrated revision available for the owner to try. Record both dates, elapsed time and the main delay once per example. A merge alone cannot establish usability. |
| Where did the owner have to intervene? | Record whether the task needed an avoidable owner correction and why. Count each affected task once against all reviewed tasks. Exclude planned decisions, approvals and merges. |
| Where did defects surface? | Count each distinct defect once at first detection. Record the stage (automation, independent review, owner use or other), the finding and a link to the synthetic regression. Keep the original stage after a fix. |
| Which artifacts helped? | Identify one document or check that changed a decision and a step to keep, simplify or drop. Explain the evidence. |

For example, [B1](https://github.com/happticde/mood-observer/issues/71#issuecomment-8167823166)
needed one owner intervention to include two local checks in
[GitHub Actions](https://github.com/happticde/mood-observer/commit/881abab4a5dfa06d991c49453fafc65647ffbea1).
Count one affected task. The four defects found in independent review
stay in that category after their regression tests pass.

At the [B4 check](#integrated-owner-check-after-b4), identify which
examples the owner can now try. Keep the [A2 correction example](#decisions-to-test-before-implementation)
pending until the owner can also undo the middle break. At [P2 #86](https://github.com/happticde/mood-observer/issues/86),
summarize the linked records, report unknowns explicitly and evaluate
the process separately from the [product outcomes](#product-outcomes).

### Pilot completion

Close the pilot after the owner reviews both outcomes and the process.
Record only approved conclusions. Update the [product sources](../product/roadmap.md#first-review-after-daily-use)
and name a workflow change or a reason to keep the current approach.
Give the next iteration a concrete check for that decision.
