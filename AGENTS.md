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
Open only the sections relevant to the current decision or work item.

| Question | Source |
| --- | --- |
| What outcome are we checking? | [Product specification](docs/product/product-spec.md) and [journeys](docs/product/user-journeys.md) |
| What behavior is expected? | [Feature IDs](docs/product/feature-catalog.md), [domain rules](docs/product/domain-model.md) and [product decisions](docs/product/product-decisions.md) |
| What has engineering accepted? | [Architecture decision index](docs/architecture/overview.md#client-strategy). Proposals remain open. |
| What comes next? | [Mood Observer project](https://github.com/orgs/happticde/projects/3) and linked issues for delivery. See the [roadmap](docs/product/roadmap.md) for release goals. |

## Learning and applying the AIDLC

Learning the [Appsfactory AI Development Lifecycle (AIDLC)](https://www.appsfactory.de/en/our-cases/aidlc-whitepaper)
through this project is a [goal in its own right](docs/product/product-decisions.md#private-use-and-development-practice).
At a significant decision, briefly explain the relevant whitepaper principle,
how we adapt it for one owner and what evidence would change the decision.
Use the current feature as the example. Keep routine updates short.

- **Product.** Start each milestone with the owner's intended outcome and
  a concrete journey. Identify what the owner needs to try or decide.
- **Engineering.** Trace the journey from feature and acceptance example
  through implementation, automated checks and independent review. Have
  the reviewer check the original intent, including what must stay unchanged.
- **Operations and feedback.** Consider what the owner must do to run,
  update and recover the app. Separate technical verification from the
  owner's judgment of usefulness. Feed conclusions back into the specification
  and catalog. Review the process separately. Identify a missed defect or a
  manual step worth automating. Keep the underlying observations private.

## Continuous integration

Apply the whitepaper's *Checks by Design* and *Process-as-Code* principles.
At milestone planning, inspect [GitHub Actions](https://github.com/happticde/mood-observer/actions)
and the latest pull requests. Propose missing automation proactively, including
builds, regression tests, coverage, accessibility and dependency checks.
Prioritize gaps that could let a broken journey pass review.

For each change, identify which [local checks](docs/agents/dev-env.md#choosing-checks)
should run automatically on pull requests to `main` and after merge. Keep
repeatable checks in version control and use the same commands locally and
in [continuous integration (CI)](https://docs.github.com/en/actions/get-started/continuous-integration).
Add or update automation within the authorized scope. Otherwise report the
gap and propose a concrete follow-up. For new or changed checks, use an
isolated synthetic case to show that a failure is reported and the correction
passes. Keep publication manual and separate.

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
   stay unchanged. Compare known limitations with the parent requirements
   and accepted decisions. Resolve routine engineering choices independently.
   Involve the user only for material trade-offs, product decisions, fundamental
   architecture changes, blockers or required permissions. For final
   acceptance, follow the issue's release checks and report readiness.
   Only create a branch and PR when repository changes are needed.
3. **Start or resume.** Check the branch, working tree and remote. Fetch
   `origin/main`. Create `codex/<issue>-<short-name>` from that base or
   resume the existing task branch. Preserve unrelated work. Set the
   project item to `In Progress` when starting and record the branch
   and planned checks in the issue.
4. **Implement and review.** Reproduce each defect with a failing test.
   Include the automated regression test with the fix and verify it passes.
   For new behavior, establish the acceptance test first. Implement the
   scoped change and update relevant docs. Run the selected checks. Review
   the full diff against the task and parent requirements, fix findings
   and rerun affected checks. If a known limitation violates a requirement,
   keep the item open until fixed or the owner explicitly revises the scope.
5. **Deliver for review.** Stage only intended files, check the staged
   diff and commit in English. Push only the task branch. Open or update
   one PR against `main` linking the issue. Verify the remote head, base
   and CI results. Report missing, skipped, pending and failed checks
   separately from passes. Local results and a manual release run cannot
   establish that pull request checks ran. Never report blocked work as complete.
6. **Hand off.** Update the issue using the [task form](.github/ISSUE_TEMPLATE/task.yml).
   Include the PR, checked commit, results and skips, remaining work,
   blockers, release readiness and next step. For a verified PR awaiting
   human review, use `Review` if available.
   Otherwise keep `In Progress` and note that the PR awaits review.
   Verify saved updates. Report the PR and next task to the user and
   stop. Avoid duplicate PRs and repeated updates.
7. **Verify the merge on resumption.** Confirm the target and compare
   the merge commit with the reviewed change. Verify CI on that commit
   and run the affected integration or documentation checks it leaves
   uncovered. Record the results even if GitHub closed the issue
   automatically. Mark implementation work `Done`
   only after its criteria pass. If verification fails or is blocked, track
   the unresolved work and next step in the issue.

## Keeping context small

Use one conversation per major decision or work package. Record accepted
changes in their source documents. Use the [task form](.github/ISSUE_TEMPLATE/task.yml)
for delivery work. Keep live task progress in the linked issue once available.
At a topic boundary, replace the short handoff with the next question, links
and unresolved checks. Avoid transcripts and duplicate task lists.
