---
name: test-quality-review
description: Review test quality and acceptance evidence against requirements. Without clear acceptance outcomes, assess test quality without claiming complete acceptance coverage.
---

# Test Quality Review

Review implementation, tests, and execution evidence without editing them. Preserve the caller's snapshot, scope, permissions, and report format; send checks requiring writes to the orchestrator.

Read [Test design and acceptance evidence](references/testing.md). It defines case selection, test levels/system boundaries, and the shared evidence mapping.

## Establish an independent basis

1. Read the original requirements, ACs, and confirmed important-journey obligations. An agreed conversation or Work Contract is sufficient. If acceptance outcomes are unclear, identify material ambiguity and limit the acceptance conclusion.
2. For clear ACs, independently derive important cases using the shared guidance before using the implementer's mapping, tests, or report as the coverage basis.
3. Inspect implementation and relevant existing tests at the assigned snapshot. If none is supplied, identify the revision and included working-tree changes. Do not limit inspection to new tests or implementation summaries.

In later rounds, validate earlier reviewer reasoning against current requirements and dependencies. Independently assess changed or previously unassessed behavior, revisit gaps, and preserve responsibility for the caller's full scope.

## Assess coverage and test quality

Compare the independent cases with the mapping, actual assertions, and execution evidence. Identify required cases omitted from the plan and explain why each uncovered case is required or optional. Accept equivalent evidence without requiring identical case lists or test counts.

Apply the shared guidance's boundary and coverage rules, then inspect:

| Concern | What to check |
| --- | --- |
| Oracle and assertions | Expected values have an independent basis. Assertions observe the required outcome rather than repeating production logic, comparing a value with itself, or merely confirming a configured mock response. |
| Readability and diagnosis | Case purpose, distinguishing inputs, and expected outcome are clear. Fixtures expose relevant setup; failures identify the broken behavior. Avoid imposing a naming style or one-assertion rule. |
| Coupling | Tests exercise supported public boundaries and survive internal refactoring. Private-state or call-order assertions need an explicit interaction contract. |
| Dependencies | Substitutes preserve what the test claims to verify. Inspect compatibility evidence for external contracts where relevant. |
| Reliability | Data, time, and randomness are controlled; asynchronous completion is observable; tests are order-independent. Retries and arbitrary sleeps do not prove reliability. |
| Execution evidence | Commands, outcomes, and snapshots support the claimed coverage. Flag ineffective behavioral assertions and unexplained failures. In a loop review, leave TDD sequence/compliance to policy review; for standalone review, inspect it when an active TDD approach is part of the supplied review basis. |

## Report

Integrate findings into the caller's report; for standalone use, return them directly. Include:

- Reviewed snapshot/scope and the availability or limitations of acceptance criteria.
- With clear ACs, the shared evidence mapping and sufficiency assessment, including material differences from the implementer's case selection.
- Actionable findings with requirement/quality concern, severity, blocking status, path/line, evidence, and required outcome; preserve supplied finding IDs.

Distinguish missing or ineffective required coverage from unavailable verification and optional improvements. The goal reviewer incorporates this assessment into the overall verdict under its review protocol. Do not create a separate tracking document.
