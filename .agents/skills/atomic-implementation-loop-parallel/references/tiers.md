# Counted verification (v2)

Use a trusted adapter per test tier. Keep builds and required journeys in `final`. Configure the following inside `environment` or the trusted project file.

```json
{
  "version": 2,
  "baseline": [["python3", "ci/tests.py", "smoke"]],
  "focused": [["python3", "ci/tests.py", "changed-tests"]],
  "candidate": [["python3", "ci/tests.py", "module"]],
  "integrated": [["python3", "ci/tests.py", "affected"]],
  "full": [["python3", "ci/tests.py", "all"]],
  "final": [["sh", "ci/build-and-e2e.sh"]]
}
```

- Each optional L0–L3 tier accepts one argv. An absent or empty tier runs `full`. L4 requires `full` followed by a nonempty `final` list. Keep `full` independent of task ID.
- When upgrading a v1 project inline, explicitly replace every nonempty baseline, candidate and integrated list with a counted command or `[]` for full coverage. Preserve all required checks. Project `final`, `verify` and `probes` remain pinned. A v2 project also pins its version and counted tiers.
- Use `AIL_STAGE`, `AIL_PROJECT` (task ID or empty), `AIL_BASE_SHA` and `AIL_HEAD_SHA`. Inspect tracked and untracked edits at L1/L2 and the integrated delta plus transitive dependents at L3. Never interpolate paths into shell code.
- On success write the executed test count as decimal digits to `AIL_TEST_COUNT`. For unknown scope or no matches, write 0 and exit successfully to request `full`. Zero full count, invalid or missing receipts, timeouts and nonzero exits block that check. Propagate genuine failures.
