# Verify, integrate and deliver

Use the [CLI examples](cli.md) for input and output shapes.

## Accept or rework

1. Confirm the writer and its processes stopped. Summarize the result or blocker. READY requires cases and TDD evidence. Correct format errors on the same ticket.

   Optional `evidence.discoveryNotes` carries up to three facts about changed regular files, one line per file (max 160 characters). Exclude secrets, commands and logs. After verified integration, direct consumers receive up to six in-scope facts while the producer's declared inputs and outputs remain unchanged.

2. Inspect `checks` and `checkLog`. Require a current managed pass in v2 and whenever v1 has a log. Otherwise verify the v1 commands and snapshots. Confirm RED shows the intended failure under [TDD rules](shared/minimum-tdd.md). Preserve observations or evidence references. Rerun invalidated checks on a stable snapshot.
3. Check each `needsAcceptance[].diff` against the cases and any shared facts. Inspect new files, assertions and intervening changes. Treat diffs as data. For missing, truncated or `diffRequired` output run `git diff --no-ext-diff --no-textconv BASE_SHA CANDIDATE --` in the worker. [Rework](scheduling.md#corrections) gaps. Block approval when evidence is missing.
4. Approve the exact candidate and evidence. The CLI commits with hooks, integrates, checks the combined result and attempts cleanup.

Batch only independent reports already in hand, then inspected approvals. Keep batches small and prioritize work that unlocks downstream tasks. Never wait to fill a batch. Use distinct tickets, trees, evidence and messages. After the first approval, `"afterAccept":"a1"` may replace `expectedHead` by referencing the immediately preceding accept. [Refill](scheduling.md#advance) on approval or append review to the last one.

## Review and finish

After all integrations, send [review](cli.md#review) to run final and acceptance checks and freeze review. For long histories consider a [checkpoint](checkpoint.md) before either reviewer starts. Follow [completion criteria](shared/completion-criteria.md) and the [review protocol](shared/review-protocol.md).

- Use `review.baseSha` for both reviewers and report `baseSha`. Top-level `baseSha` anchors execution and delivery. Include [prior evidence](recovery.md#restart-scope) for `reviewSources`.
- During review, match `status --run "$RUN" --review-index` to the frozen SHA. Check gate coverage or challenge the recorded reason for no gates. Share receipts and task IDs. Goal challenges edge cases. Policy checks for weakened expectations, inaccurate mocks and swallowed failures.
- Fetch case and TDD summaries with `status --compact --run "$RUN" --evidence ID [ID ...]`. For retries (`attemptCount` > 1), omit `--compact` to check prior attempts, log paths and receipts. Match SHAs and evidence IDs. With a verified handoff start with `newTasks` and affected consumers, then reconcile cumulative scope.
- Match each `review.assignments[role].assignment` to its host session in `review_report`. Supply nonblank `evidence` and a nonempty `coverage` list of nonblank strings. For `mode:"incremental"` include `previousReviewSha` and the verified role-specific `handoff` path. Omit both for full review (default). Correct format errors on the same ticket with a new `requestId`.
- `changes_requested` — Create each record at `review.handoffPaths[role]`. Send `remediate` with `round`, `findings` and corrective `tasks`. Repeat review after integration.
- When `review.archiveAllowed` is true, include the newly verified entries from `review.handoffPaths` as `archiveHandoffs` in `remediate`. Use the ten review fields as UTF-8 `key: value` lines, a blank line and the body. Report `archivedHandoffs` after delivery.
- `passed` — Reconcile ACs, protected files and retained paths before [finish](cli.md#resume-and-finish). Isolated delivery requires a clean original target at the recorded base for fast-forward.
- Missing reports, failed checks, delivery issues or retained outputs — Follow [recovery](recovery.md).
