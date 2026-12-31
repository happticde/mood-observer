# Mood Observer

Build Mood Observer for the owner's private daily use on phone and desktop.
Prioritize [taking breaks and understanding the daily signal](docs/product/product-spec.md#what-counts-as-success).
Commercial operation and hosting other people's data are outside the goal.
Preserve self-hosting, account isolation, end-to-end encryption and recovery.
Use synthetic observations in tests, issues and reviews. Keep personal
histories out of the repository, project board and automation logs.

## Starting a task

Read [the handoff](docs/agents/handoff.md) for context and
[development checks](docs/agents/dev-env.md) before running project commands.
When [resuming in a fresh chat](#keeping-context-small), verify the handoff
before acting. Open only the sections relevant to the current decision or work item.

| Question | Source |
| --- | --- |
| What outcome are we checking? | [Product specification](docs/product/product-spec.md) and [journeys](docs/product/user-journeys.md) |
| What behavior is expected? | [Feature IDs](docs/product/feature-catalog.md), [domain rules](docs/product/domain-model.md) and [product decisions](docs/product/product-decisions.md) |
| What has engineering accepted? | [Architecture decision index](docs/architecture/overview.md#client-strategy). Proposals remain open. |
| What does the v0.2.0 pilot need? | [Work packages](docs/architecture/implementation-plan-v0.2.0.md#work-packages), [owner decisions](docs/architecture/implementation-plan-v0.2.0.md#owner-decisions) and [final acceptance #67](https://github.com/happticde/mood-observer/issues/67). |
| What comes next? | [Mood Observer project](https://github.com/orgs/happticde/projects/3) and linked issues for delivery. See the [roadmap](docs/product/roadmap.md) for release goals. |

## Learning and applying the AIDLC

Use [v0.2.0 as the first full pilot](docs/architecture/implementation-plan-v0.2.0.md)
of the [Appsfactory AI Development Lifecycle (AIDLC)](https://www.appsfactory.de/en/our-cases/aidlc-whitepaper).
Start each milestone with the owner's intended outcome and a concrete journey.
Trace one real need from the owner's decision through delivery, private use
and a change to the next iteration. At significant decisions, briefly explain
the whitepaper principle, our adaptation and what evidence would change it.
Keep routine updates short.

The owner acts as **Product Pilot** for intent and usability, **Engineering
Pilot** for technical trade-offs and merges, and **Operations Pilot** for
home operation, personal use and publication. Reuse decisions already made.
Ask about material choices at the point they matter. Never infer owner
approval from passing tests, an agent review or a merge.

### Agent responsibilities

Use the roles relevant to the task. Give each agent the same feature,
decision, journey, boundaries and expected result. Parallel work within one
issue is useful when it preserves independent judgment.

| Role | Contribution |
| --- | --- |
| Product | Turn the owner's need into a journey and an early interactive example. Record the owner's decision in the product sources. |
| Architect | Check accepted decisions, affected dependencies, access boundaries and open trade-offs. |
| Quality assurance (QA) | Derive the acceptance example and rejection cases from the journey before coding. Verify the visible result independently of the implementation. |
| Coding | Implement the smallest reviewable change. Keep the tests and reproductions with it. |
| Review | Compare the full diff and evidence with the original need. Look for an omitted sequence or an unchanged state the tests missed. |
| Infrastructure | Automate repeatable checks and builds. Verify how failures reach reviewers and how the environment can be reproduced. |
| Operations | Rehearse updates, interruptions and recovery on disposable copies. Report operating effort and outstanding risks. |

For product changes, use a separate QA or review agent to challenge the
implementer's assumptions. If independent review is unavailable, state the
gap and what was checked locally. Never label self-review as independent.
An agent review cannot satisfy a separate security assessment.

### Decisions and evidence

Use the [pilot checkpoints](docs/architecture/implementation-plan-v0.2.0.md#owner-decisions)
and the existing [task form](.github/ISSUE_TEMPLATE/task.yml). In **Acceptance
criteria**, connect the feature and decision to a visible outcome and what
must stay unchanged. In **Verification**, link the revision, commands,
results and independent findings. In **Handoff**, state the decision still
needed and who acts next. For each task, update the
[process measures](docs/architecture/implementation-plan-v0.2.0.md#development-process)
as evidence arrives, at review and after merge. Track avoidable owner
corrections, where defects first surfaced and time to a usable feature.
Keep one source for each result. A missing decision holds only dependent work.

If the owner rejects the interaction, revise the journey and repeat the
example. If the behavior fails, add a regression and repeat the affected
checks. At release handoff, link the [pilot review](docs/architecture/implementation-plan-v0.2.0.md#learning-from-the-pilot)
so it stays visible after publication. After use, update the specification
and catalog from owner-approved conclusions and evaluate the development
process separately. Keep observations private.

## Continuous integration

Apply *Checks by Design* and *Process-as-Code*. When planning a milestone,
inspect [GitHub Actions](https://github.com/happticde/mood-observer/actions)
and recent pull requests. Identify gaps in builds, regression tests, test
coverage, accessibility and dependency checks proactively. For each change,
select the [checks that cover the risk](docs/agents/dev-env.md#choosing-checks)
before coding. Run focused local checks for the changed behavior. Use
the same versioned commands for those checks locally and in
[continuous integration (CI)](https://docs.github.com/en/actions/get-started/continuous-integration).
Use GitHub Actions for the wider regression suite.
For every task, [match local checks to GitHub Actions](docs/agents/dev-env.md#matching-local-checks-to-github-actions)
before coding and again before handoff. Include checks added during review.
Automate repeatable checks in the same change for pull requests to `main`
and pushes to `main`. In **Verification**, account for each local-only
check with a concrete reason, evidence and next step.

- **Before recommending merge**, verify the current pull request revision,
  applicable [quality checks](docs/architecture/implementation-plan-v0.2.0.md#checks-before-and-after-merge)
  and review findings. A missing, skipped, pending or failed required check
  holds the recommendation. Report gaps in GitHub enforcement separately.
- **After merge**, verify the actual `main` commit and its push runs.
  Count each passing GitHub Actions step as evidence for the scenarios
  and variants it covered, including combined journeys. Do not repeat
  them locally. Run the smallest local check needed for a coverage gap,
  failure investigation or explicit owner request. A green pull request
  alone cannot close the issue.
- **When checks change**, demonstrate a failure and correction with a
  disposable synthetic example. Keep publication manual. Changing repository
  rules or enabling a deployment needs its own authorization.

## Verification scope and evidence

Choose the [checks for this change](docs/agents/dev-env.md#choosing-checks).
Verify affected journeys and dependencies during development and after
merge. Test related fixes together on their common merged revision.
Reserve full acceptance for a release candidate.

In the issue's Verification section, name the environment, the permitted
actions, the expected result and why the chosen checks cover the risks.
Use only synthetic accounts, observations, credentials and recovery
material. Keep personal profiles, production data and third-party systems
outside the test. Report sanitized results without secrets, raw traffic
or database dumps.

- **Local regression tests.** Use the [documented fixtures](docs/agents/dev-env.md)
  with disposable profiles and isolated services. Simulate damage and
  interruptions only in test copies. Check both the permitted operation
  and the expected rejection. Verify what stays unchanged across restarts,
  retries and background work, including other accounts and pending edits.
- **Device checks.** Use authorized test devices. Record desktop and
  Android results separately. Identify simulated components and the
  behavior they leave unverified. For v0.1.0 use the documented local
  fixtures for offline recording and authenticated sync.

Use the current milestone's acceptance issue to decide which evidence is
required. The [v0.1.0 criteria](docs/architecture/implementation-plan.md#final-acceptance)
cover the technical foundation. Deployment and independent security assessment
were outside that milestone.
Keep [questions about deployment and personal use](docs/architecture/security-architecture.md#evidence-still-required)
separate. Use only authorized test deployments for any future checks.
Record owner-approved scope changes in the acceptance issue.

Before a full run, check the current milestone's release prerequisites.
While blocked, report the gap and continue focused work. For final acceptance,
record each result against the same reviewed, merged commit. If a required check
fails or cannot run, keep its criteria intact. Record the blocker and the
next step, including any authorization needed.
Keep the release on hold until all required pre-release checks pass.

### Release acceptance log

For every release acceptance run, start a local, append-only log outside
the repository before the first check. Record the milestone, acceptance
issue, exact candidate commit and a unique run identifier. Use
Coordinated Universal Time (UTC). Give the owner the local path so
the next chat can resume from it.

- Log each step before starting it. Include the UTC time, attempt,
  environment, variant, expected outcome and sanitized command or action.
  Have long-running processes write progress directly to the log. Flush
  each entry as it happens, including individual results and cleanup.
- Record the finish time, duration, outcome, exit code when available
  and reason for any failure or skip. Preserve first failures and retries.
  Keep separate runs distinct. Identify parallel groups and report elapsed
  time without adding overlapping durations. Follow the
  [matrix evidence rules](docs/agents/dev-env.md#accepting-enrollment-results).
- After an interruption, check for active processes and reconcile their
  results and cleanup before retrying. Mark missing evidence as unknown.
  Distinguish a chat or tool interruption, a permission denial and a test
  failure. Timing alone cannot establish the cause. Respect the original
  device authorization limits.
- Exclude secrets, personal data, device identifiers, raw traffic and
  database contents from the log. When authorized, update the candidate's
  existing verification record in the acceptance issue with sanitized
  results, gaps and next steps. Keep the local log and chat history private.

## Standard AIDLC workflow

Follow this delivery workflow when the user asks in any language to
**take the next available GitHub project task through a pull request (PR)**
or names an issue for that workflow. That request covers one issue,
its project and issue updates,
implementation, verification, review, commits, task branch push and PR.
Respect narrower requests. Leave merges, releases and documentation
publication to the user.

1. **Select one issue.** Check live project fields, active work and linked
   PRs first. Keep one implementation task in progress. An open final
   acceptance issue can track blockers while that work proceeds.
   Resume the task or reconcile its merged PR before selecting new work.
   If only human review or merge remains, report the PR and stop. If the
   user names an issue, check its prerequisites and flag any conflict.
   Otherwise choose an unblocked task in the current milestone, using
   priority when available and then board order. Verify dependencies against
   merged work. If the board is unavailable or nothing is ready, explain
   the blocker. Never infer readiness from the handoff alone.
2. **Confirm scope.** Read the issue, comments, parent, milestone, final
   acceptance issue and relevant decisions. Before implementation, trace the
   affected features and existing journeys. Define an end-to-end example
   with the starting state, actions, expected visible result and what must
   stay unchanged. Check the relevant [owner decision](docs/architecture/implementation-plan-v0.2.0.md#owner-decisions)
   before building a changed interaction. Compare limitations with parent requirements
   and accepted decisions. Resolve routine engineering choices independently.
   Involve the user only for material trade-offs, product decisions, fundamental
   architecture changes, blockers or required permissions. For final
   acceptance, follow the issue's release checks and report readiness.
   Only create a branch and PR when repository changes are needed.
3. **Start or resume.** Check the branch, working tree and remote. Fetch
   `origin/main`. Create `codex/<issue>-<short-name>` from that base or
   resume the existing task branch. Preserve unrelated work. Set the
   project item to `In Progress` when starting and record the branch
   and planned checks in the issue. Link the accepted example and its
   decision date when available.
4. **Implement and review.** Reproduce each defect with a failing test.
   Include the automated regression test with the fix and verify it passes.
   For new behavior, establish the acceptance test first. Implement the
   scoped change and update relevant docs. Run the selected checks. Use
   the [review responsibilities](#agent-responsibilities) to check the full
   diff against the task and parent requirements. Fix findings
   and rerun affected checks. If a known limitation violates a requirement,
   keep the item open until fixed or the owner explicitly revises the scope.
5. **Deliver for review.** Stage only intended files, check the staged
   diff and commit in English. Push only the task branch. Open or update
   one PR against `main` linking the issue. Verify the remote head, base
   and CI results. Match each local check and variant to its actual job
   and step or document the exception. Report missing, skipped, pending
   and failed checks separately from passes. Local results and a manual release run cannot
   establish that pull request checks ran. Never report blocked work as complete.
6. **Hand off.** Update the issue using the [task form](.github/ISSUE_TEMPLATE/task.yml).
   Include the PR, checked commit, results and skips, remaining work,
   blockers, release readiness and next step. For a verified PR awaiting
   human review, use `Review` if available.
   Otherwise keep `In Progress` and note that the PR awaits review.
   Verify saved updates. Report the PR and next task to the user and
   stop. Avoid duplicate PRs and repeated updates.
7. **Verify the merge on resumption.** Confirm the target and compare
   the merge commit with the reviewed change. Apply the
   [post-merge checks](#continuous-integration) and link the push run.
   Record the results even if GitHub closed the issue
   automatically. Update the same verification record and process measures.
   After the verified B4 merge, run the
   [integrated owner check](docs/architecture/implementation-plan-v0.2.0.md#integrated-owner-check-after-b4)
   and record the owner's verdict in #74 before proceeding with dependent work.
   Mark implementation work `Done` only after its criteria pass. If verification
   fails or is blocked, track the unresolved work and next step in the issue.

## Keeping context small

**Offer a fresh chat proactively.** Keep one major decision or work package
per conversation. Suggest a switch after a product decision, a completed
plan, a PR handoff or a release. If a long conversation obscures the next
step, offer to resume the same task at a safe stopping point.

**Prepare the handoff yourself.** Keep decisions in their source documents
and delivery progress in the linked issue. Refresh the [project handoff](docs/agents/handoff.md)
when the project focus changes. In a short opening message, include the
current goal and scope, branch and relevant uncommitted or untracked work,
checks and blockers, links to settled decisions, and **one next action**
with its expected result. Omit transcripts, private data and duplicate lists.
For pending CI, link the run and name the evidence still needed. Do not
schedule a local repeat of the same suite in the next chat.

**Switch on explicit request.** “Continue in a new chat” or its equivalent
in any language is enough. Create a fresh chat in the same project and
local checkout with that message. Leave the old chat idle. If creation
is unavailable, give the owner the ready-to-use message. A switch grants
no new permissions and does not advance an issue or approve a decision.

**Resume from evidence.** Check the branch, working tree including new files,
and relevant issue or PR against the handoff. Reconcile stale details before
acting. Reuse recorded decisions and ask only about material gaps. For the
[pilot review](docs/architecture/implementation-plan-v0.2.0.md#learning-from-the-pilot),
count handoffs where the owner had to repeat known context out of all
observed handoffs. Keep only the counts and the reason for any gap.
