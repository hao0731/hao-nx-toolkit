# Start and delegate

## Start

Set `WF` to the installed absolute `scripts/workflow.py`. From the original checkout, pipe JSON to `--input -`. Save `runId` as `RUN`.

Before fixing the plan, check which tasks would serialize. A write overlapping another task’s reads or writes, or a shared resource name, prevents overlap. Narrow broad paths to actual inputs and outputs. Keep real conflicts and order dependencies explicit.

By default run `python3 -B "$WF" start --compact --prepare 1 --input -`. For a [planning checkpoint](checkpoint.md) use `--prepare 0` instead. Reuse the [preflight input](shared/work-contract.md#required-dependencies-before-planning) as `dependencies`. Supply the contract, [host](hosts.md), [checks](environment.md) and tasks. Replace these example values.

```json
{
  "dependencies":{"agents":["implementer","policy-reviewer","goal-reviewer"],"skills":{"handoff":"/path/handoff","test-quality-review":"/path/test-quality-review"}},
  "contract":{"workId":"API-42","goal":"Support v2","acs":{"AC1":"Both clients accept v2"},"source":"ticket"},
  "host":{"concurrent":true,"isolatedWriters":true},
  "checks":[["python3","ci/all.py"]],
  "requiredAcceptance":["compat"],
  "environment":{"protectedPaths":["ci/all.py"],"acceptance":{"compat":["python3","ci/compat.py"]}},
  "tasks":[
    {"id":"api","objective":"Publish v2","acs":["AC1"],"writes":["proto"],"produces":["v2"]},
    {"id":"client","objective":"Read v2","acs":["AC1"],"consumes":["v2"],"reads":["proto"],"writes":["client","tests/client"]},
    {"id":"server","objective":"Serve v2","acs":["AC1"],"dependsOn":["api"],"reads":["proto"],"writes":["server","tests/server"],"resources":["db:test"]}
  ]
}
```

- Keep `contract.goal` brief. State shared constraints once and outcomes in `contract.acs`. Resolve conflicts against the agreed source before dispatch.
- Map every AC in the DAG. Each task needs a unique `id`, assigned `acs`, nonempty `writes` and an `objective` describing its slice. Packets omit an objective identical to the sole AC. Mark later cases pending. Writers choose local details.
- Declare literal relative reads/writes, including tests, exports, generators and locks. Directories cover descendants. Declare cross-path dependencies and one producer per consumed contract. Combine inseparable changes.
- Use `discoveryNotes` only for already known entry points in tracked files at the starting SHA. First attempts receive relevant hints for unchanged files and [direct dependencies](integration.md#accept-or-rework).
- Keep `contract.workId` stable across [restarts](recovery.md#restart-scope). `maxAttempts` (including the first) and `maxReviewRounds` default to 3.
- Include `mainSessionId` when available. For 12+ increments with a known Main ID and approved same-session summarization, set `checkpointEvery:"auto"`. A positive integer sets an explicit interval. Otherwise omit it. At `implementationCheckpoint` follow [checkpoint recovery](checkpoint.md). Repairs and remediation skip grouping.

## Advance

Parallel defaults to three active tasks (`limit`). `--prepare N` caps synchronous preparations per `start` or `advance` (default 0). Use `--prepare 1`, dispatch immediately and [refill](cli.md#advance) while writers work. Stop refilling when no ticket arrives. Claim lock timeout is max(60 seconds, `environment.timeoutSeconds`) per lock.

Keep at most one state-changing Main command in flight. If the host tracks it reliably, collect other reports or read stable inputs while it runs. Check its result before another mutation or dispatch. On uncertainty, [reconcile](recovery.md#resume).

Keep the revision and `expectedHead` for single integrations or individual receipt SHAs for batches. Recover deltas via `status --compact --run "$RUN" --since REVISION`. Compact summarizes successful checks including final. Only `check --compact` shortens failures over 4 KiB, with rerun instructions.

## Dispatch

Dispatch each new `launch` ticket once. `pendingAssignments` and replayed receipts are reminders. Use a fresh session for `new`. Only retry the same execution in the same checkout with `reuseSessionId` for `reuse`. Send `packetRef`, root, case mapping and protected paths. Direct the writer to `instructions` and `checkOrder`.

If only Main knows the session ID, send [bind](cli.md#advance). IDs available at completion bind through [report](integration.md#accept-or-rework).

## Corrections

- Send `rework` with `assignment`, `sessionId`, `writerStopped:true` and `feedback`. For stale work or replacement follow [handoff recovery](recovery.md#writer-replacement).
- Use `replan` with `planRevision` and `changes` to adjust scopes, resources or edges of pending tasks before preparation. Objectives and ACs stay fixed. Reassess active and integrated consumers.

## Measure a run

Use `status --run "$RUN" --metrics` alone. Missing milestones return null. Durations can overlap.

- From registration, `firstIssueMs` measures time to the first ticket, `firstReviewMs` to the first freeze and `wallMs` to completion. Measure earlier planning and actual worker startup externally.
- `issued` counts tickets (`new`, `reuse`). `discoveryHints` counts upstream hints delivered.
- `reuseCandidates` counts adjacent parallel tasks with a direct dependency on changed files. It never authorizes session reuse.
- `issueToReportMs` sums waits for `timedReports`. `commandMs` totals recorded stage commands, excluding writer check logs.
