# OpenAPI for Nx

Lint and bundle OpenAPI 3.0.x contracts in YAML or JSON. Compare a contract with Git history or a release artifact and detect removed contracts. To generate Go code, add the [Go adapter](https://github.com/hao0731/hao-nx-toolkit/tree/main/packages/openapi-go/).

## Install and run

Start at the root of a workspace with stable Nx `^23.2.0 || ^24.0.0`. With npm, replace `pnpm nx` with `npx nx`. If you already have a contract, run just the first command and [adopt your document](#adopt-an-existing-contract).

```sh
pnpm nx add @hao-nx-toolkit/openapi
pnpm nx g @hao-nx-toolkit/openapi:contract --name=shipping-api --title="Shipping API"
pnpm nx run shipping-api:bundle
```

Open `dist/contracts/shipping-api/openapi.yaml` to see the combined document. Edit `contracts/openapi/shipping-api/openapi.yaml` and its referenced files, then rerun `bundle`. It runs lint first. To check the source alone, run `pnpm nx run shipping-api:lint`.

`nx add` registers the plugin and installs Redocly CLI 2.97.0 by default. If you installed the package manually, run `pnpm nx g @hao-nx-toolkit/openapi:init`. It preserves compatible stable Redocly 2.x declarations and accepts `--skipInstall`, `--skipFormat`, and `--governance`.

## Customize a new contract

`contract` requires `name` and accepts `directory` (default `contracts/openapi/<name>`), `title` (project name), `apiVersion` (`1.0.0`), `specVersion` (`3.0.3`), `format` (`yaml` or `json`), `layout` (`modular` or `single`), and comma-separated `tags`. The first listed format and layout are the defaults. The modular layout illustrates local references alongside the entry document.

## Adopt an existing contract

Use `adopt` for an existing document and its local Redocly configuration. The generator accepts optional `redoclyConfig` and otherwise reuses `redocly.yaml` or `redocly.yml` when present.

```sh
pnpm nx g @hao-nx-toolkit/openapi:adopt --name=shipping-api \
  --directory=services/shipping/api --entry=swagger.yaml --redoclyConfig=redocly.yaml
```

The generators check that Nx can see the project configuration and inputs they plan to write. If Nx ignores a file, update the relevant `.nxignore` or `.gitignore` rule to include it, or generate into a different directory.

## Nx project tags

To assign Nx tags, pass `--tags=team:shipping,scope:orders` when you create a project
with `contract`, `adopt`, or `init --governance`. Omit `--tags` to leave the field unset.
Adopting an existing project preserves its tags.

## Project and workspace settings

The plugin infers targets for projects with `metadata.openapi` in Nx project configuration. Set `entry` and optionally `redoclyConfig` (default `redocly.yaml`) as paths relative to the project. Add each project that owns a referenced schema to the contract's `implicitDependencies`. Keep referenced files and rule inputs visible to Nx. Remote references, missing files, and cross-project references without a declared dependency fail validation. Add positive `additionalInputs` filesets for custom JavaScript rule data when Nx cannot infer the input. For example, use `["{projectRoot}/rules/data/**/*.txt"]`. Disable caching for a customized lint or bundle target when its dynamic inputs cannot be enumerated.

```json
{
  "metadata": {
    "openapi": {
      "entry": "openapi.yaml",
      "redoclyConfig": "redocly.yaml",
      "additionalInputs": ["{projectRoot}/rules/data/**/*.txt"]
    }
  },
  "implicitDependencies": ["shared-schemas"]
}
```

Register the plugin as an object in `nx.json` to customize target names, output location, breaking defaults, or discovery. The default names are `lint`, `bundle`, and `breaking`, with output under `dist/contracts/<name>/openapi.yaml`. Scoped and other nonportable names receive a unique filesystem-safe directory. Choose a workspace-relative bundle path that does not start with `!` or contain parentheses. Nx 23.2 cannot safely cache those paths. Set the plugin’s `options.include` to workspace-relative globs to opt in to conventional `openapi.yaml`, `openapi.yml`, and `openapi.json` discovery. Omit `include` or use an empty array to discover only explicitly registered contracts.

```json
{
  "plugins": [
    {
      "plugin": "@hao-nx-toolkit/openapi",
      "options": {
        "lintTargetName": "verify-spec",
        "bundleTargetName": "assemble-spec",
        "breakingTargetName": "compare-spec",
        "bundleDirectory": "dist/api bundles",
        "breaking": { "against": "origin/main", "failOn": "warning" }
      }
    }
  ]
}
```

With the custom names above, run `pnpm nx run shipping-api:compare-spec`. The remaining examples use the default names and output directory.

The bundle target depends on lint. It retains internal references by default and supports `--dereferenced`. Lint's `--format` defaults to `codeframe` and accepts `stylish`, `codeframe`, `json`, `checkstyle`, `codeclimate`, `summary`, `markdown`, `github-actions`, and `junit`.

The workspace validates prerequisites after Nx merges target settings. Retain the same-project lint dependency on bundle and the bundle dependency on breaking if you extend `dependsOn`. Choose a bundle output outside contract entry points, referenced files, Redocly configuration, and declared extra inputs.

## Compare with a baseline

For comparisons, install oasdiff 1.46.0 on `PATH` or pass `--oasdiffBinary=./tools/oasdiff`. Run `pnpm nx g @hao-nx-toolkit/openapi:doctor` to check your tools. If the contract exists on `origin/main`, run `pnpm nx run shipping-api:breaking --against=origin/main`. For a new project, save a copy of the quickstart bundle **before** editing your contract.

```sh
mkdir -p artifacts
cp dist/contracts/shipping-api/openapi.yaml artifacts/shipping-api-v1.yaml
```

After editing the sources, compare against that saved copy. The task rebuilds the current bundle.

```sh
pnpm nx run shipping-api:breaking --baselineFile=artifacts/shipping-api-v1.yaml \
  --format=json --reportFile=dist/reports/shipping-api.json
```

In protected CI, set `NX_BASE` to a fetched Git commit containing the contracts. After [enabling governance](#governance-and-troubleshooting), check for removed projects before running affected comparisons. The OpenAPI inventory task checks names and renames only. Pass the policy selector to `breaking`.

```sh
pnpm nx run openapi-governance:check-deletions --against="$NX_BASE"
pnpm nx affected -t breaking --against="$NX_BASE" --policy.source=baseline --format=json \
  --reportFile='dist/reports/{protocol}/{projectName}.json'
```

| Option              | Behavior                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `against`           | Git commit, branch, or ref. Defaults to `origin/main` when no source is configured.                                                                   |
| `baselineFile`      | Workspace-relative path to a trusted, self-contained bundle, mutually exclusive with `against` at the same setting level.                             |
| `baselineEntry`     | Workspace-relative path in the selected historical commit. Use `current` policy for entries that predate Core adoption.                               |
| `policy.source`     | `current` (default) applies current settings. `baseline` applies the mode recorded in the selected Git snapshot.                                      |
| `policy.mode`       | `enforce` (default) fails when the oasdiff threshold is reached. `warn` records the same finding and succeeds with a warning.                         |
| `severityLevels`    | Optional oasdiff severity file. Project metadata paths are relative to the contract root. Workspace and CLI paths are relative to the workspace root. |
| `failOn`            | `error` (default) sets the threshold at oasdiff errors. `warning` includes oasdiff warnings.                                                          |
| `format`            | `text` by default or `json` for a machine-readable report.                                                                                            |
| `onMissingBaseline` | `fail` by default or `skip-new` after checking a valid historical inventory.                                                                          |
| `reportFile`        | Optional workspace-relative path. Use `{protocol}` and `{projectName}` to isolate reports from shared CI invocations.                                 |
| `oasdiffBinary`     | Optional executable override. Defaults to `oasdiff` on PATH.                                                                                          |
| `renames`           | Optional one-to-one object mapping historical project names to current project names.                                                                 |

Set workspace defaults under the OpenAPI plugin's `options.breaking` in `nx.json`. Project `metadata.openapi.breaking` overrides individual defaults, and CLI options override the project. `against` and `baselineFile` select the comparison input. Nx's `--base` selects affected projects independently.

`policy.source=baseline` reads the mode from the tracked historical contract declaration in `project.json` or `package.json`, then the applicable OpenAPI plugin registration in historical `nx.json`, then the plugin default `enforce`. The comparison uses the same pinned Git snapshot for both the contract and policy, including after a directory move or verified project rename. An explicit `baselineEntry` must match the registered historical entry. Use `policy.source=current` for standalone `baselineFile` artifacts or explicit `--policy.mode` overrides. A verified new contract uses `enforce` and still needs `--onMissingBaseline=skip-new` to pass when there is no historical entry.

Protect the CI definition and where it gets the selector and commit. Baseline policy fixes only `policy.mode`. Protect task selection, `failOn`, `severityLevels`, tool binaries, and rule changes separately.

An internal contract can opt into warning mode in its project configuration.

```json
{
  "metadata": {
    "openapi": {
      "entry": "openapi.yaml",
      "breaking": {
        "policy": { "mode": "warn" }
      }
    }
  }
}
```

To adjust one rule while keeping enforcement for other errors, leave `policy.mode` at `enforce`. Create `oasdiff-levels.txt` beside the project's `openapi.yaml` with the line `new-required-request-property warn`. Set `"severityLevels": "oasdiff-levels.txt"` inside `metadata.openapi.breaking`. The plugin passes this [severity file](https://github.com/oasdiff/oasdiff/blob/main/docs/SEVERITY-LEVELS.md) to oasdiff. With `failOn=error`, oasdiff warnings stay visible and remain advisory. With `failOn=warning`, they reach the threshold and fail in `enforce` mode. Configuration, missing baseline, comparison, and report write failures block the task in either mode.

JSON reports include `protocol`, `project`, the baseline and revision identities, the detected oasdiff version, the effective `policy` with its `source`, and `findings` with severity, location, rule ID, message, and action. `status` records detection, `decision` records the policy outcome, and `success` matches the task result. A warned breaking change has `status: "breaking"`, `decision: "warn"`, and `success: true`. Existing consumers can continue reading `result`, `changes`, and `failOn`. Baseline policy reports include `policyOrigin` with the Git revision, historical project name when present, and whether the mode came from the project, workspace, or default. A verified new project records `reason: "new-project"`. Text output shows the same policy provenance. Source positions refer to the analyzed bundles identified in the report. A report generated without running oasdiff, such as a verified `skipped-new`, records a null version.

The `{protocol}` placeholder expands to `openapi`. The `{projectName}` placeholder uses the literal name for simple portable names such as `shipping-api` and a filesystem-safe component for other names. Consumers that previously read hashed OpenAPI report filenames should use the new paths or the report's `project` field. If multiple OpenAPI tasks specify a shared path without `{projectName}`, the plugin appends a project-specific suffix.

Git comparisons read a pinned commit and its reference tree. If Git history is shallow, fetch the comparison commit and history. When `baselineEntry` selects a registered historical contract, the comparison validates its historical Redocly configuration. Use a trusted `baselineFile` for historical Redocly configurations that require custom transformations. A `skip-new` result requires a valid historical inventory and no unexplained removals. Keep a contract project name stable across directory moves. For a deliberate rename, add a workspace mapping such as `"renames": { "shipping-v1": "shipping-api" }` under plugin `breaking` while the selected baseline still contains the old name. Breaking comparison still runs against the old contract. Remove mappings once the selected baseline contains the new name.

## Governance and troubleshooting

```sh
pnpm nx g @hao-nx-toolkit/openapi:init --governance=true
pnpm nx run openapi-governance:check-deletions --against=origin/main
```

Run the governance task independently of affected selection so it can detect projects absent from the current graph. An unexplained deletion fails governance in either content policy mode. It uses workspace `breaking.against` and `breaking.renames` by default and accepts overrides for both. See the [GitLab merge request example](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/gitlab/).

Run `doctor` to inspect available tools, target names, and baseline configuration. Use `pnpm nx show project shipping-api --json` to inspect inferred targets and `pnpm nx run shipping-api:bundle --graph` to inspect task order. Lint and bundle are cacheable. If results look stale, validate declared project dependencies and additional inputs, then use `--skip-nx-cache` to compare a fresh build. Breaking and deletion checks run on every invocation.

If you build an Nx plugin that consumes OpenAPI contracts, import the contract descriptor and bundle helpers from `@hao-nx-toolkit/openapi/devkit`. Use `readOpenApiContractSources` to check ownership and list the entry document and its references.
