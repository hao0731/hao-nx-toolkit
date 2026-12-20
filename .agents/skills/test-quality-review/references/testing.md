# Test design and acceptance evidence

This is the shared guidance for implementation planning and acceptance review. The caller determines whether to implement or review; this reference does not authorize edits. Keep the case selection and evidence in assignments, reports, and relevant handoffs, not a separate tracking file.

## Derive cases from requirements

For new or repaired behavior, select representative cases from the original requirements before implementation. During review, independently derive the important cases before using the implementer's mapping or tests as the coverage basis.

Consider relevant input/output partitions, values at and around input boundaries, state transitions, failure outcomes, and consequential combinations. Include preconditions, postconditions, or invariants only when supported by the agreed contract. Explain the selection through behavior and risk. Do not enumerate every combination or require every technique for every AC.

Expected observable outcomes must follow requirements, worked examples, or another independent oracle. Do not infer requirements from the production algorithm. Clarify material ambiguity. Without clear acceptance outcomes, limit conclusions to test quality rather than claiming complete acceptance coverage.

Outline future work only as needed; refine the current increment's cases as new evidence emerges. Mark cases assigned to later increments as pending. Explain material exclusions without using them to waive required coverage.

## Select test scope

An **input boundary** separates cases such as values below and at a limit. A **system boundary** is an interface or collaboration exercised by a test. Record both where relevant.

Choose the least costly scope capable of detecting the relevant failure:

| Level | Evidence it can establish |
| --- | --- |
| Unit | Local rules and state transitions. |
| Component | Rendering and interactions within the selected component. |
| Integration | Collaboration across the relevant real system boundary. |
| E2E | A complete journey across its agreed entry point, interactions, and outcome. |

Classify by actual dependencies and boundaries, not runner or filename. Do not mock away the boundary being verified. Several tests may jointly establish an AC, but their combined coverage must leave no required interaction unverified.

Confirmed important user journeys retain their explicit E2E obligations. Existing coverage can suffice; do not impose per-ticket quotas or repeat every edge case at every level. Explain additional E2E choices through risks smaller tests cannot adequately cover. Use appropriate checks for engineering constraints, such as architecture checks or benchmarks.

## Acceptance-to-test mapping

Maintain one compact mapping, grouping cases that share a rationale or boundary:

| Field | Content |
| --- | --- |
| Requirement | Requirement/AC ID and original source. |
| Cases and rationale | Selected partitions, input boundaries, state/failure cases, and why they matter. |
| Expected outcome | Observable result and independent basis. |
| Tests and assertions | Planned entry points or actual test locations and assertions; distinguish new, reused, and supplemental coverage. |
| Test scope | Level, system boundary, choice rationale, and real dependencies or substitutes. |
| Execution evidence | Commands, actual outcomes, and tested snapshot/log references; distinguish dirty-tree results. |
| Gaps | Pending or missing cases, material exclusions with reasons, and unavailable verification. |

Inspect assertions and run applicable existing tests before crediting reused coverage. Distinguish test existence, execution, and sufficiency: passing tests, matching names, or a coverage percentage alone do not establish acceptance. Skipped, stale, unrun, or environment-blocked checks are not current passing evidence.

With clear ACs, classify acceptance evidence as **sufficient**, **partial**, **missing**, or **unverified**. These describe evidence, not whether a reviewer merely inspected the area. Required coverage gaps must be remedied; unavailable required verification prevents completion, including an unavailable required E2E environment.
