---
name: atomic-implementation-loop
description: Implement agreed work sequentially with one delegated writer, bounded implementer reuse, atomic commits, and separate policy and goal reviews.
---

# Atomic Implementation Loop

The main agent orchestrates, verifies, and commits. Only the `implementer` changes implementation files. Keep one writer at a time.

## Prepare

Follow the dependency checks in the [work contract](references/shared/work-contract.md) first. Pipe the dependency input to `python3 -B references/shared/preflight.py` from the installed skill directory with Python 3.9+. If Python is unavailable, manually verify every manifest entry and read the required files. Keep the resolved paths and recheck them after context loss. Apply the [verification policy](references/shared/verification-policy.md). Read the external testing guidance and [minimum TDD rules](references/shared/minimum-tdd.md) before planning.

Keep the queue, counters, useful findings and verification state in working context and recovery summaries. Replace stale facts. Do not create additional tracking files or replan agreed scope.

## Execute an increment

1. Select the session using [Implementer sessions](references/implementer-sessions.md), which owns counter definitions, reuse decisions, and recovery rules. When replacing an implementer, use the external handoff's implementer mode before dispatching its successor. No handoff is needed for ordinary reuse or a first assignment.
2. Dispatch one assignment with the following context:

   | Session | Supply |
   | --- | --- |
   | New | Role instructions; Work Contract/source references; worktree and expected HEAD; execution number, objective, relevant ACs, scope/non-goals; policies and protected user changes; exact testing-guidance path and relevant mapping; active TDD skill/fallback and minimum rules; required checks; exact validated handoff path when replacing a session, plus recovery instructions for interrupted work. |
   | Reused | Current HEAD, increment/objective, relevant ACs, scope, checks, and changed context. Unchanged constraints remain active. |

3. Wait until editing stops. Confirm the returned session identity, expected HEAD, and protected work are unchanged. Inspect all changed and new files, assertions, and snapshot-linked results. Reconcile the increment's important cases with its evidence, including newly discovered cases and work explicitly pending in later increments.
4. Run relevant repository checks in check-only mode. Return scope violations, ineffective/missing coverage for claimed completed behavior, or failures for rework within the existing budget. Missing required verification or stalled progress blocks acceptance. Do not credit a committed snapshot with checks that depend on unrelated dirty files; verify separately when needed.
5. Confirm HEAD and protected work/staging are still unchanged. Stage only the accepted increment's paths, inspect the staged diff, and commit immediately using repository conventions. Exclude `.handoff/`. If unrelated changes are staged, use `git commit --only -- <paths>`. Recheck hook-produced changes and verification; confirm the commit contains only the increment and leaves none of its changes uncommitted.
6. Verify the integrated commit against the previous verified HEAD. Record the SHA, useful discovery deltas, and remaining queue. Never create WIP/catch-all commits, rewrite history, bypass hooks, or push. Apply session selection before the next assignment.

## Review and finish

Follow the [review, remediation and completion rules](references/shared/completion-criteria.md) and [review protocol](references/shared/review-protocol.md). Run remediation through the same single-writer increment loop.
