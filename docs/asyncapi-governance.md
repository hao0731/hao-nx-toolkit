# Review AsyncAPI compatibility settings

Use a trusted, fetched commit for `NX_BASE`. This example assumes you have
already fetched `origin/main`. Enable governance once
with `pnpm nx g @hao-nx-toolkit/asyncapi:init --governance` and commit the
generated project. Run both Git compatibility checks in CI. The independent governance target
checks every managed contract, including projects outside the affected set.

```sh
export NX_BASE="$(git rev-parse origin/main)"
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --policy.source=baseline
pnpm nx affected -t breaking --base="$NX_BASE" --against="$NX_BASE" --policy.source=baseline
```

Both targets compare effective settings with the pinned commit for projects
that are present in both revisions, including verified renames. For analyzer selection and override rules, workspace settings
supply defaults and project metadata takes precedence. A runtime
`payloadAnalyzer` selection takes precedence over both. Changing the active
analyzer or adding, removing, or changing a persisted native override rule
requires review even when the content policies warn.

Track configured override files in Git. The checks compare the classifications
for each rule pattern and action, so whitespace and JSON key order are
irrelevant. Moving a project with the same rules preserves its rule
configuration. Missing or invalid required files fail as input errors. Rule
and analyzer findings identify the project or rename, the baseline commit,
and the old and new values. Reports identify the current analyzer version
when available and mark the historical version as unavailable when the
baseline lacks version information.

A verified new project can still use `--onMissingBaseline=skip-new`. A saved
bundle compared with `--baselineFile` uses current settings.

## Warn when a lint policy cannot be verified

A Spectral ruleset can extend an npm module or load custom functions.
Even if the tracked files are identical, Git cannot establish that these
dependencies behave the same way. By default, `lint-policy-unverifiable`
blocks both `breaking` and `check-deletions`. Changing `policy.mode` or
`policy.unclassified` does not relax this check.

Starting in 0.9.0, merge the following setting into your **existing**
AsyncAPI registration in `nx.json` to keep this review as a warning.
Preserve your other plugins, options and inclusion filters.

```json
{
  "plugins": [
    {
      "plugin": "@hao-nx-toolkit/asyncapi",
      "options": {
        "breaking": {
          "governance": { "lintPolicyUnverifiable": "warn" }
        }
      }
    }
  ]
}
```

The check still reports `lint-policy-unverifiable` with
`severity=review-required` and `action=warn`. If this is the only finding,
the report has `status=review-required`, `decision=warn` and `success=true`.
The setting applies independently of the content policy, including
`policy.source=baseline`. Detected ruleset changes, inventory failures and
missing or malformed required local ruleset files still fail the task.

To restore blocking, remove the option or set it to `"fail"`. The option
does not affect `lint` or a saved-bundle comparison. Review changes to
`nx.json` in protected CI because the baseline does not pin this exception.

Protect the CI workflow and its baseline selection separately. Apply your
review controls to changes to the workflow, tool declarations, and lockfile.
Pin the Nx, plugin, and AsyncAPI tool versions that run in CI. A Git baseline
records settings and rule files. The comparison runs with the tools installed
for the current job.

See the [AsyncAPI plugin guide](../packages/asyncapi/README.md#compatibility-and-contract-inventory)
for baseline policy and content reporting.
