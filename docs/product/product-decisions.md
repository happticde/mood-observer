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

Review these decisions against the [success questions](product-spec.md).
Record later changes with their evidence and identify which decisions they replace.
