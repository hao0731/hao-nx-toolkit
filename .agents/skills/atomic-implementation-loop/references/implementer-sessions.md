# Implementer sessions

The orchestrator owns session selection and counters. Keep one writer and one assignment active at a time.

## Counters

| Counter | Default | Counting rule |
| --- | --- | --- |
| Execution number | Increasing positive integers | Allocate on the first dispatch of an increment, including remediation. Keep the number for retries. |
| Distinct increments per session | `max_increments_per_session = 3` | Count each execution number on its first dispatch to that session, including interrupted attempts. |
| Corrective assignments per increment | `max_rework_assignments_per_increment = 2` | Count implementation assignments after the initial attempt, including recovery of unfinished work. Handoff-only assignments do not count. |

Accept user-specified positive session limits and nonnegative rework limits. Preserve counters across compaction, handoffs, and review rounds; session replacement does not reset an increment's rework budget. Never evade limits by rotating back to old sessions, renumbering unfinished work, or enlarging an increment.

## Select the next session

Apply the rows in order:

| Situation | Action |
| --- | --- |
| The same increment needs correction or recovery, but its rework budget is exhausted | Stop further implementation with BLOCKED and report the evidence and required decision. Handoff-only preservation does not authorize another attempt. |
| No current session exists, continuation is unavailable, context is unreliable, or the user requests a reset | Start fresh; complete handoff/recovery first when replacing a session. |
| The same increment needs rework and the current session's context remains reliable | Reuse it, even at its distinct-increment limit. |
| A new increment would exceed the session limit | Start fresh. |
| A new increment meets all reuse conditions below | Reuse the current session. |
| A new increment fails any reuse condition | Start fresh after safe handoff. |

For a new increment, all reuse conditions must hold:

- The Work Contract and worktree are unchanged.
- The increment fits the session's original behavior/component scope.
- Its concrete code entry points and test commands are already known and relevant.
- The latest verified report supports proceeding without broad discovery or an unresolved architecture decision.

Record the shared paths/symbols and checks as the reuse reason, or the failed condition/limit as the switch reason. A commit, failed test, or compaction alone is not a reset reason. Refresh changed facts; repeated rediscovery or reliance on superseded decisions indicates context loss.

## Identity and recovery

Record each session's original scope, assigned execution numbers, and actual tool-returned continuation identity. Use the tool's documented continuation mechanism with that identity. An unexpected new session identity is a reset: confirm the previous writer has stopped, inspect changes, and recover before further implementation.

For a fresh session, disable history inheritance when supported, for example `fork_turns="none"`. Supply a self-contained assignment; report unavailable isolation instead of claiming it. Use the external handoff skill when replacing an implementer, including interrupted work. Preserve its remaining rework budget. Stop if the identity, outstanding changes, or safe recovery cannot be established.

Keep an outgoing implementer available only for rework or missing handoff facts. Retire it after an accepted handoff using a supported close operation when available.
