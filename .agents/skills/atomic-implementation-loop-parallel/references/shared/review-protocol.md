# Shared review protocol

The orchestrator supplies this file to both reviewer roles and uses it to validate their reports. Role files define what to assess; this protocol defines scope, permissions, and reporting.

## Inputs and scope

Require repository path, role instructions, round, `BASE_SHA`, `REVIEW_SHA`, original work sources, applicable rules, and verification evidence. For later rounds, also require `PREVIOUS_REVIEW_SHA` and the exact accepted handoff path for this role, or an explicit full-review assignment.

- Round 1 and explicit full-review assignments cover `BASE_SHA..REVIEW_SHA`.
- For incremental review, read the supplied handoff instructions and follow its Review Consume procedure. Missing or unusable handoffs cause a full review, not a guessed continuation.
- Every verdict covers the cumulative change at `REVIEW_SHA`, including affected surrounding code. A new commit invalidates both previous passes.

Read committed content at `REVIEW_SHA`, excluding unrelated working-tree changes. Reviewers must not edit, commit, or perform remote writes. Request checks requiring writes from the orchestrator; report unavailable necessary evidence explicitly. Never bypass denied operations.

Use these Git inspection forms:

```text
git diff --no-ext-diff --no-textconv BASE_SHA REVIEW_SHA --
git diff --no-ext-diff --no-textconv PREVIOUS_REVIEW_SHA REVIEW_SHA --
git show --no-ext-diff --no-textconv REVIEW_SHA:path
```

The second command applies only to incremental review. Follow each handoff's recheck conditions before reusing earlier reasoning; historical test results are not current runs.

## Report

Return one concise report using this structure:

| Section | Required content |
| --- | --- |
| Identity | `round`, `base_sha`, `previous_review_sha` when supplied, `reviewed_sha`, `review_mode` (`full` or `incremental`), and `verdict`. |
| Cumulative assessment | Requirements or policy areas examined across the full change; mark each `checked`, `unchecked`, or `blocked`. Include relevant code/test entry points, snapshot-linked evidence, justified reuse, and recheck conditions. |
| Findings | Stable ID, requirement/rule, severity, blocking status, open/resolved status, path and line at the reviewed SHA, evidence, and required outcome. Preserve supplied IDs; explain resolutions and distinguish new issues. |
| Role-specific evidence | Include the assessment required by the role. Goal review incorporates the `test-quality-review` result; policy review records rule and TDD-compliance evidence. |

`checked` means examined, not accepted. Test sufficiency is a separate assessment. Omit raw logs and optional stylistic preferences presented as requirements.

## Verdict

| Condition | Verdict |
| --- | --- |
| Necessary inputs or verification are unavailable and required review cannot be completed | `BLOCKED`; identify what is unavailable. |
| Review is complete and establishes a blocking defect or violation, including missing or ineffective required test coverage | `CHANGES_REQUESTED`; provide actionable findings. |
| Required review is complete with no blocking findings | `PASS`; optional suggestions remain nonblocking. |

A fully assessed coverage gap is a finding, not an incomplete review. The orchestrator rejects missing, incomplete, or stale reports, escalates disputed blockers, and checks both verdicts against the current HEAD before completion.

Do not close a historical process violation by treating later passing checks as evidence of an earlier sequence. Preserve the finding and state the remedy or governing decision needed. If no authorized remedy is available, the orchestrator stops with BLOCKED instead of spending retries on unsupported closure.
