# Implementer handoff

Use this mode only when replacing an implementer, including recovery of interrupted work. Ordinary reuse, the first assignment, and completion without a successor need no handoff.

## Create

Require the actual outgoing session ID, worktree root, original work source, outgoing execution number, last accepted HEAD, and next assignment/recovery scope. Missing identity or state blocks safe handoff.

Write `.handoff/<key>-incremental-<NUMBER>.md` under the worktree. Use the orchestrator’s positive execution number for `NUMBER`. Keep it across interruptions. Gaps are normal.

The main agent drafts from verified reports when sufficient. If material facts are missing, request one focused handoff-only assignment from the outgoing implementer, naming the gaps and destination. It may write only that document. If the outgoing session is unavailable, first confirm it has stopped writing, then reconstruct from verified records as the recovery author; never invent its identity.

Use this structure:

```markdown
---
subagent_id: "<actual outgoing session ID>"
author: "<actual author>"
increment: <positive execution number>
worktree: "<absolute root>"
accepted_head: "<last accepted commit SHA>"
status: draft
---

## Source and next scope
- Original source and relevant Requirement/AC IDs; next assignment, constraints, and non-goals.

## Accepted progress and entry points
- Relevant completed behavior and commits; code symbols, tests, fixtures, and reusable abstractions.

## Decisions and discoveries
- Decisions with reasons; scoped search findings and evidence; conditions requiring recheck.

## Verification and remaining work
- Commands, results, and snapshots; active TDD approach/fallback and relevant red/green evidence.
- Relevant acceptance-to-test mapping using the caller's evidence format, including case rationale, discoveries, and pending work.
- Open risks, protected user changes, and outstanding edits. Distinguish these from completed coverage.
```

The main agent curates the next scope and validates the record against the accepted commit before marking it `accepted`. For unfinished attempts, use `interrupted`, record every outstanding change separately, and supply explicit recovery instructions and the remaining rework budget. Handoff-only work does not consume that budget.

Return the exact path, recorded HEAD/status, and unresolved gaps. The orchestrator supplies the successor's minimum TDD rules separately; the handoff is not their only source.

## Consume

Read the assigned path first. Verify work source, worktree, status, accepted HEAD, and next scope against the assignment. Normal continuation requires `accepted`; `interrupted` requires the main agent's recovery instructions. Resolve mismatches with a refreshed record or an explicit verified delta before editing. Stop if safe recovery cannot be established.

Start with the listed symbols and tests. Refresh changed facts against the current code, requirements, and repository rules. Broaden discovery only for a concrete gap or mismatch, changed dependency, or failing check; name the reason and search narrowly first.
