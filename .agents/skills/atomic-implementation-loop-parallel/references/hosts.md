# Host capabilities

Confirm host support before planning. At assignment, verify access to the installed CLI, dependencies and assigned checkout, including the packet for writers. Stop on missing access. Use explicit working directories and absolute edit paths.

## Mode selection

Declare `host.concurrent` for simultaneous delegation and `host.isolatedWriters` for safe writes in separate prepared worktrees. Supply both booleans truthfully. Honor a supported explicit mode. Stop and agree on an alternative if unsafe.

| Mode | Requires | Execution |
| --- | --- | --- |
| `sequential` | Delegation | One assignment at a time, even if the host supports concurrent reviews. |
| `hybrid` | Concurrent delegation | One writer on integration. Overlap stable reads, independent checks and reviews. |
| `parallel` | Both capabilities | One dedicated checkout per increment. |

For automatic selection without estimates omit `mode` and `cost`. With both capabilities, the controller selects Parallel if its greedy schedule finds overlap. Otherwise it uses Hybrid on concurrent hosts or Sequential on synchronous hosts.

For automatic selection with estimates use `"mode":"auto","cost":{"taskSeconds":{"a":30,"b":50},"overheadSeconds":10}`. State assumptions. Supply positive whole seconds per task and nonnegative extra setup, coordination and integration time. Only use Parallel when eligible group savings (sum minus longest, totaled across groups) exceed overhead. Inspect `modeDecision`. Replanning preserves mode.

## Delegation

Use the host's configured roles and actual session IDs. Verify permissions and the assigned root before writes. Use the prepared checkout without creating another. Wait for confirmed inactivity before moving, continuing or replacing a session.
