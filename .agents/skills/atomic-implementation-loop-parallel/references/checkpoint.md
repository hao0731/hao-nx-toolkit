# Main checkpoints

`checkpoint` reads a verified snapshot. It never requests compaction or authorizes dispatch. If the host can safely summarize and restore the same Main session and the user allows it, use the host's native action only at these idle boundaries.

| Boundary | Before summarizing | Verify on return |
| --- | --- | --- |
| Long planning history | Start once with `--prepare 0`. This registers the run and checks the integration checkout. Save the start input and revision before any assignment. | Match the original plan, target, ACs and pending IDs. |
| `implementationCheckpoint` | All workers have stopped. | Target, contract, completed IDs and pending work. |
| First freeze with a long history | Neither reviewer has started. | Contract, frozen SHA and both review tickets. |

Never summarize during active assignments or checks. Preserve the original checkout, absolute `WF`, `RUN`, revision (`REV`), verified SHA, launch state and unstored constraints. If restoration is unavailable, skip summarization.

Read the snapshot before summarizing and again on return from the original checkout and reconcile it with actual host activity.

```sh
python3 -B "$WF" checkpoint --run "$RUN" --revision "$REV"
```

For replay, changed state or uncertain activity use [recovery](recovery.md#resume). After verification, or if skipped with context intact, [refill](scheduling.md#advance) with empty events or [begin review](integration.md#review-and-finish) at the corresponding boundary.
