# Environment contract

Review checkout trust, hooks, generators, setup and shared effects. Worktrees do not sandbox credentials. Never copy secrets, ignored trees or another checkout’s dependencies. Use approved host access and redact logs.

## Integration target

Resolve uncommitted dependencies. `integrationMode:"isolated"` defers delivery until dual PASS. `direct` commits to the original and requires a clean, prepared target without bootstrap or rebuild. With `auto` (default), isolate dirty or unprepared targets and automatically selected single-writer modes. Other ready targets, including explicit Hybrid, use Direct.

## Checks

Use argv lists in `environment`. Review committed `.ail/config.json` before enabling `trustProject:true`. Inline options override unprotected keys. Use `verify` for prerequisites checked at every validation. For installs, generated files, version pins or shared services read [workspace setup](workspace.md).

- **v1 (default)** — Provide `candidate` or top-level `checks`. Baseline and integrated default to candidate. Final defaults to integrated. Include required journeys at final. Supply explicit target-wide commands when the candidate uses `{project}`. Use runners that reject empty discovery. For direct `node --test` the CLI also checks the standard TAP/spec summary.
- **v2** — Use [counted adapters](tiers.md) for per-stage selection and receipts. Omit top-level `checks`.
- **Capabilities** — List necessary names in top-level `requiredCapabilities`. Match each to an `environment.probes` argv, e.g. `{"browser":["python3","ci/browser_smoke.py"]}`. Exercise the real operation on each prepared checkout before baseline. For browsers open a local page and assert its contents.

## Independent acceptance

- Keep all project and user requirements. Map ACs to existing independent tests or targets first. Share a gate across ACs when it checks each outcome. Add only missing cases.
- Require independent evidence for material boundaries and prior regressions. Derive expected results from the contract, trusted fixtures or a real producer. Pair rejected or redacted inputs with similar valid values. Check mixed batches and downstream storage or exports where relevant. Run prior regressions at the earliest applicable candidate check.
- Pin gate names in `requiredAcceptance` and commands in `environment.acceptance`. Project and inline names must be distinct. Every gate runs on each freeze. Only if none applies, explain why in top-level `acceptanceNotApplicable` (e.g. documentation only).

```json
{
  "requiredAcceptance": ["producer"],
  "environment": {
    "protectedPaths": ["fixtures/expected.json"],
    "acceptance": {"producer": ["node", "ci/producer.mjs"]}
  }
}
```

## Protected inputs

Keep selection rules, independent expectations and runners outside writer scopes. The CLI pins tracked literal entry points for v2 counted tiers, explicit `final`, `verify`, probes and acceptance. It recognizes direct executables and simple Python, Node and shell script invocations. Declare exact tracked `protectedPaths` for indirect inputs, including target definitions, package scripts, independent tests, fixtures and v1 selectors. Project and inline lists combine. Review external paths separately.

Require checks to target the current checkout and propagate failures. Use stable baseline output or a separate smoke test. Only an assigned [repair](recovery.md#recovery-inputs) may reproduce a matching known failure at L0.
