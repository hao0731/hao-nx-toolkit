# Prepare the work contract

1. Read the agreed conversation, ticket or document and the applicable repository instructions. Record the original worktree, branch, fixed `BASE_SHA = HEAD`, staging, unstaged edits and untracked files. Protect local configuration and user work. Ask before overlapping edits or relying on uncommitted user changes. Never automatically stash, overwrite or discard them.
2. Record the goal, numbered requirements and acceptance criteria, sources, constraints, non-goals and confirmed important journeys with E2E obligations. Clarify material ambiguity and confirm unsettled journey scope. No ticket format is required.
3. Read the resolved testing guidance. Inspect relevant code and tests. Derive representative cases and keep one acceptance-to-test mapping as evidence evolves. Choose technical test boundaries autonomously. Explain genuinely indivisible changes.
4. Read the [minimum TDD rules](minimum-tdd.md). Use an additional `tdd` skill if available and readable. Otherwise record the bundled fallback and continue.
5. Present the contract, test choices, gaps, increments and execution limits. Proceed without pausing for routine technical decisions. Preserve the contract, expected HEAD, evidence, session identities, budgets, handoffs and unresolved issues across context compaction.

## Required dependencies before planning

Use the [dependency manifest](dependencies.json). Confirm that the host actually allows delegation to each named agent. Keep its model and permissions. Never substitute general agents or infer availability from files. Only implementers edit product files. Reviewers are read-only. Only the main agent accepts evidence and manages Git.

Resolve each external skill through the active host's project or global installation. Supply absolute directories, respecting host precedence and explicit overrides. Stop on ambiguity. Use this input shape with actual verified roles and locations only.

```json
{"agents":["implementer","policy-reviewer","goal-reviewer"],"skills":{"handoff":"/absolute/path/to/handoff","test-quality-review":"/absolute/path/to/test-quality-review"}}
```

Include tdd under skills when available. Use the [preflight helper](preflight.py) as directed by the loop. If any required role, permission or listed file is missing or unreadable, report BLOCKED with the missing items before editing, setup or delegation. Never auto-install dependencies. Use the resolved test-quality-review/references/testing.md for case design. Pass exact paths to children and require access from their assigned checkout before work. Resolve links relative to each external skill. Reconfirm host permissions on recovery.
