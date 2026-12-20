# Recover or close

## Resume

Find active runs with `list`. Use `status --run "$RUN"` for the full record, adding `--since REVISION` only for deltas. Inspect `phase`, `allowedActions`, `blockReason`, operations and attempts. Restore pinned files and dependencies. Reconfirm host access. Wait on busy locks without deleting them.

- **Batch errors or lost responses** — Inspect `completedIds`, `failedId`, optional `receipt` and `notRunIds`. Keep the committed prefix. Replay identical events with original IDs for receipts only. Use new IDs for corrections. Reconcile `in_progress` before retrying.
- **Writers** — Match `pendingAssignments` and running tasks to host sessions. Dispatch only a current ticket confirmed never started. Stop affected processes before retrying. Preserve uncertain work.
- **Reconcile** — Use [resume](cli.md#resume-and-finish) with `{}` or [specific inputs](#recovery-inputs). Check active tickets and failures before returning to [scheduling](scheduling.md#advance) or [integration](integration.md).
- **Mode fallback** — Resolve writers and failed preparations first. Send a `mode` event with a [mode](hosts.md#mode-selection) allowed by both current and original host capabilities. The integration checkout stays fixed.

## Restart scope

Match the branch and stable `contract.workId`. If either ID is absent, match exact source, goal and ACs. Reconcile changed requirements. Cancellations carry forward spent rounds and the lower limit, even for unpublished work. Never restart to reset a budget.

Review includes adjacent unreviewed ranges ending at HEAD, excluding covered work and unpublished isolated commits. Fetch `reviewSources` evidence via `status --run ID`. Start with fresh reviewers and full review.

Ambiguous scope prevents registration. Inspect reported runs and intervening history, restoring missing Git objects first. Require user confirmation of a cumulative range covering outstanding work and replacements without unrelated changes. Retry start with full hashes, every reported ID in order and a reason.

```json
{"reviewScope":{"runs":["ID"],"expectedHead":"CURRENT_SHA","baseSha":"AGREED_SHA","reason":"Verified replacement history"}}
```

## Writer replacement

Preserve edits. Follow the external implementer handoff procedure. Validate the outgoing record and include its absolute `handoff` path on [rework](scheduling.md#corrections). The replacement inherits the same execution and remaining attempts.

## Interrupted reviewers

Match `review.missing`, `review.received`, `review.verdicts` and `reviewerNext` to host activity. Never relaunch from replay, invent a verdict or replace a submitted report.

Send `review_recover` via `advance` per affected role. Copy the ticket and **role revision** from `review.assignments[role]`. Include `sessionId` when known.

```json
{"type":"review_recover","requestId":"g2","role":"goal","assignment":"GOAL_TICKET","revision":17,"status":"stopped","hostConfirmed":true,"reason":"Host confirmed cancellation without a report"}
```

| Observation | Action |
| --- | --- |
| `running` | Wait. |
| `unknown` or `lost` | Reconcile with the host. Timeouts and missing IDs cannot establish inactivity. |
| `not_started` | Confirm no launch occurred. Use the existing ticket once. |
| `stopped` | Confirm execution ended. Prefer resuming the original session. |

The last two require `hostConfirmed:true`. Before dispatching or resuming either, record `unknown` to withdraw that confirmation. If resumption is impossible, add `"replace":true` and a reason to a confirmed stop event. Use the new ticket with a fresh independent session. One replacement per role per round. Preserve the other report and budget. [Closure](#close-without-delivery) requires confirmed inactivity for every missing role.

**Legacy adoption** — For `da2b469` reviews, stop the old controller. Only when `status` offers `adoptReview`, send `{"adoptReview":{"expectedRevision":42,"expectedHead":"FROZEN"}}` with current values to `resume` from the original checkout. Reports survive. Reconcile missing roles as unknown.

## Recovery inputs

Use `resume` unless an event is specified.

- **Interrupted checks** — Match `activeChecks` to host processes. After confirming commands and descendants stopped, send `{"stoppedChecks":["CHECK_ID"]}`. Retry candidates only on unchanged snapshots and evidence. Otherwise inspect and request rework.
- **Final checks** — Inspect `finalFailure`. Resolve transient issues before a fresh `review` event. For a confirmed product regression (`final`, `exit`) send `remediate` with `source:"final"`, `failureId`, `expectedHead`, `findings` and new `tasks`. Limit to `maxAttempts - 1` such plans. Failed freezes consume no review round.
- **Applied commit** — `{}` revalidates Git and reruns integrated checks. For a confirmed product failure send a `repair` event with `assignment`, `expectedHead` and `feedback`. This spends another attempt on the applied HEAD. Hold other work off the target until verified.
- **Repair baseline** — Only the designated repair or correction may reproduce one `known_failure` with identical SHA, command, exit code and normalized output. Probes and remaining checks must pass.
- **Git** — Reconcile lost responses. Inspect hooks, index, parents, paths and operation markers before `retryGit:true`. Retry only an unchanged staged commit or unapplied operation on its recorded base. Resupply `accepted` and `reviewSha` during delivery recovery.
- **Setup** — Use `retrySetup:true` only for repeatable setup. To retain a failed preparation and change mode outside active repair, send `releasePreparation` with the task ID and `processesStopped:true`. With no assignments, `abandonSetup:true` plus `processesStopped:true` releases registration and preserves checkouts.
- **Cleanup** — Read `cleanup.items` in `status --compact` even if `retained` is empty. Inspect the reported cause. Preserve unknown files, unarchived handoffs and unverified work. Use `cleanup.retry` only after resolving the cause. After delivery, retry from the original target branch containing the delivered commit. Recheck status. Do not loop on unchanged blockers.

## Close without delivery

Blocked review or exhausted retries stop dispatch. Reservations persist until closure. Confirm all writers, [reviewers](#interrupted-reviewers), checks and Git operations stopped. Resolve ambiguous Git operations. When `allowedActions` includes `close`, send this alone to `resume` with current values.

```json
{"close":{"reason":"review blocked","expectedRevision":42,"expectedHead":"HEAD_SHA","preserve":true,"processesStopped":true}}
```

- Include `close.stoppedAssignments` for every running or launch-pending ticket, e.g. `{"TICKET":"HOST_ID"}`. Use `null` only for a confirmed unlaunched, unbound ticket.
- Acknowledge an applied but unverified SHA in `close.unverifiedHead`. If the original branch advanced during isolated work, inspect both histories, set `close.observedTargetHead` to its full SHA and keep `expectedHead` at the integration SHA.

`cancelled` releases reservations while preserving evidence, edits, commits and retained worktrees. Neither branch moves. Report unfinished work and paths. Never claim DONE.
