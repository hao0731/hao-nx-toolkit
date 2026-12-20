# Review handoff

The main agent creates one handoff per reviewer role only when another review round will run, after both reviewers stop. Include a role that passed. Reviewers remain read-only; keep each role's history separate.

## Create

Require worktree, original work source, actual outgoing reviewer ID, role (`policy-reviewer` or `goal-reviewer`), completed round, `BASE_SHA`, reviewed SHA, and that role's report.

Write `.handoff/<key>-<reviewer_role>-review-<ROUND>.md` under the worktree for the completed round. Verify any supplied destination matches. If evidence or provenance cannot be validated, record why and assign a full review next round instead of fabricating an accepted handoff.

Record these metadata:

| Field | Value |
| --- | --- |
| `subagent_id`, `author`, `reviewer_role`, `worktree` | Actual identities, role, and root. |
| `round`, `base_sha`, `reviewed_sha` | Completed round and reviewed revision range. |
| `review_mode` | `full` or `incremental`. |
| `status` | `draft` or `accepted`. |
| `verdict` | Historical `PASS`, `CHANGES_REQUESTED`, or `BLOCKED`. |

Keep the body focused on:

- Original requirements or policies and next review scope.
- Cumulative assessment, evidence, and findings from the role's report, preserving stable finding IDs and necessary resolutions.
- Recheck conditions, unavailable verification, and unresolved risks.
- For goal review, the independent case reasoning and acceptance-evidence assessment from `test-quality-review`, including material differences from the implementer's plan and any limitation from absent ACs.

Validate against the report and committed evidence, then mark `accepted`. Acceptance confirms an accurate record, not code approval; never upgrade the verdict. Return its exact path and gaps. This record's `reviewed_sha` becomes the next assignment's `PREVIOUS_REVIEW_SHA`.

## Consume

Verify the assigned path's accepted status, source, worktree, role, preceding round, matching `BASE_SHA`, and `reviewed_sha = PREVIOUS_REVIEW_SHA`. Check that `BASE_SHA` is an ancestor of `PREVIOUS_REVIEW_SHA`, which is an ancestor of `REVIEW_SHA`.

If missing or unusable, report why and perform a full review. An unavailable required input or verification still blocks approval; full-review fallback does not waive it or reset the round count.

Otherwise inspect `PREVIOUS_REVIEW_SHA..REVIEW_SHA` and:

1. Recheck prior findings and trace affected behavior through dependencies, callers, interfaces, and tests, including unchanged files.
2. Fill previously unchecked or blocked coverage. Validate assumptions before reusing prior reasoning; historical execution results are not current runs.
3. Broaden review when requirements, policies, architecture, or shared interfaces change, up to a full review when prior coverage is unreliable.
4. Reconcile the entire `BASE_SHA..REVIEW_SHA` scope and return the assigned role's report. Do not restrict review to earlier findings or reread unchanged material without a coverage or impact reason.
