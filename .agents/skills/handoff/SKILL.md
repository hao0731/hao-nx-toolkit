---
name: handoff
description: Create or consume compact, verifiable handoffs for implementer replacement/recovery or successive review rounds of the same role.
---

# Handoff

Main selects the next scope and curates the local record. Never commit a handoff.

## Select a mode

Read only the relevant procedure:

| Situation | Procedure |
| --- | --- |
| Replacing an implementer, including interrupted work | [Implementer Create / Consume](references/implementer.md) |
| Continuing a later round of the same reviewer role | [Review Create / Consume](references/review.md) |

## Shared record rules

- Verify the full outgoing host ID in `subagent_id`. Record the author separately. Filename `<key>` equals that ID for `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`, otherwise `sha256.` plus the lowercase SHA-256 hex digest of its full UTF-8 bytes.
- Create `.handoff/` in the assigned worktree as needed. Reject symlinks, tracked destinations and unrelated collisions. Never infer the record from order, time or sequence number.
- Update only drafts matching source, session, role or mode, sequence and snapshot. Preserve accepted records. Changed scope needs a verified delta or new record.
- Consolidate verified decisions, reasons, entry points, findings, evidence, gaps and recheck conditions into one self-contained record.
- Stay within 600 words unless accuracy, coverage or recovery requires more. Explain exceptions. Reference files and logs without copying transcripts, credentials or unnecessary personal data.
- Main verifies the snapshot and content even when authoring. Never claim unobserved execution, acceptance or completion.
- Write only the designated handoff. Preserve HEAD, staging, product files, protected changes, other records and ignore rules. Read back the file and return its exact path and gaps.

Consumers verify the assigned record against current code, requirements, policies and scope. Acceptance validates context only. It never grants code approval or limits inspection.
