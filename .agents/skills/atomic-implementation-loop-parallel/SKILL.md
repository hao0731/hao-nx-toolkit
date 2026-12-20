---
name: atomic-implementation-loop-parallel
description: Implement agreed multi-part changes with delegated writers, isolated Git worktrees, atomic commits, TDD and independent reviews. Use for parallel requests or substantial cross-module work. Skip small edits.
---

# Atomic Implementation Loop Parallel

Main coordinates delegation with Git 2.34+ and Python 3.9+. Keep one writer per checkout and one integrator per target. Never push, rewrite history, bypass hooks or discard user work.

Use the [CLI reference](references/cli.md), packets, results and command help. Do not read bundled scripts during normal operation. Inspect only the affected code if the documented interface cannot resolve a required safety check or a blocking error.

## Plan

1. Follow the [work contract](references/shared/work-contract.md). Before planning, pipe its dependency input to `python3 -B references/shared/preflight.py` from this installation.
2. Confirm the [host](references/hosts.md). Reuse and pin suitable [checks](references/environment.md) under the [verification policy](references/shared/verification-policy.md). Inspect only what determines acceptance, interfaces, scope, dependencies or safety.
3. Use one [start input](references/scheduling.md) as the plan. Validate any supplied plan in place. Stop exploring once every AC is covered and eligible work is safe.

## Coordinate

Start with `--prepare 1`. Only for an approved [post-plan checkpoint](references/checkpoint.md) use `--prepare 0` first. Dispatch each `launch` immediately, then refill free slots. Writers trace local code and refine cases. Revisit the plan only for a gap, changed dependency or blocker.

[Inspect and integrate](references/integration.md) candidates, then review the combined result. Require successful CLI delivery before DONE. Report mode, limits, recovery actions and available timings.

Read applicable sections once. On failure, interruption or uncertain state, pause affected work and [reconcile](references/recovery.md) before dispatch.
