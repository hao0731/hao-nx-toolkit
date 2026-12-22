# Contract graph diagnostics

OpenAPI, OpenAPI Go, AsyncAPI, and Protobuf can report recoverable contract graph errors while Nx builds the rest of the project graph. Set `onGraphError` to `report` on each participating plugin registration in `nx.json`. The default is `throw`, which preserves each plugin's existing error behavior. Nx configuration errors and failures loading the plugin still appear as graph errors.

```json
{
  "plugins": [
    {
      "plugin": "@hao-nx-toolkit/openapi",
      "options": { "onGraphError": "report" }
    }
  ]
}
```

Add one `check-graph` target to a workspace governance project. Every participating plugin ships this executor, and any one installed plugin can check the diagnostics from all four.

```json
{
  "name": "contracts",
  "targets": {
    "check": {
      "executor": "@hao-nx-toolkit/openapi:check-graph",
      "cache": false
    }
  }
}
```

Run `pnpm nx run contracts:check` from CI or a pre-commit check. The executor visits the whole graph and exits nonzero if any participating plugin has reported a problem. This includes manifests that could not produce a generation target and projects outside the affected selection. Run the same command after repairs. The graph reflects repaired files without an Nx reset.

Use `nx show project <name> --json` or `nx graph --print` to read the diagnostic arrays in `metadata.contractDiagnostics`. The keys are `openapi`, `openapi-go`, `asyncapi`, and `protobuf`.

```json
{
  "openapi": [
    {
      "plugin": "@hao-nx-toolkit/openapi",
      "project": "catalog",
      "file": "contracts/catalog/openapi.yaml",
      "code": "OPENAPI_GRAPH_INPUT",
      "message": "contracts/catalog/openapi.yaml: OpenAPI input \"contracts/catalog/schemas/item.yaml\" cannot be tracked by Nx. Use an existing file assigned to an Nx project and check .gitignore and .nxignore."
    }
  ]
}
```

The `plugin` field contains the full package name. The `file` is workspace-relative and `project` is included when the plugin can identify it. Codes begin with `OPENAPI`, `OPENAPI_GO`, `ASYNCAPI`, or `PROTOBUF`. The `GRAPH_MANIFEST` suffix identifies discovery or target inference errors. `GRAPH_INPUT` and `GRAPH_DEPENDENCY` identify problems validating inputs, relationships, or task safety. OpenAPI uses `OPENAPI_GRAPH_BUNDLE_OUTPUT` when a bundle overlaps another bundle or a generation output. When two bundles overlap, both owners receive a diagnostic and both bundle tasks are blocked, including cache restoration. Lint can still run when its inputs are valid. Overlaps with contract sources or declared `additionalInputs` use `OPENAPI_GRAPH_INPUT`. When OpenAPI or the generation plugin uses report mode, a participating generation manifest reserves its declared output directory independently of the effective Nx target outputs. This protection applies when a discovery error suppresses the target or an authored override changes its outputs. An unreadable or ambiguous output declaration reserves the generated project root. AsyncAPI defaults to `generated` only when the field is omitted. Use the message for the path and repair instructions. An orphan manifest may appear on a diagnostic-only graph node with no generation target.

OpenAPI uses `OPENAPI_GRAPH_TARGET` for conflicts in effective Nx target configuration. An authored command, package script, or target override can prevent OpenAPI targets from being inferred or replace them during graph assembly. In report mode, the discovered contract still participates in input checks. The workspace check reports input problems alongside target conflicts, and bundle tasks protect those inputs when running or restoring cached output. Rename the conflicting targets or configure distinct target names in `nx.json`.

Contract tasks with blocking diagnostics fail before Nx restores a cached result or the executor writes to disk. Go generation checks participating generators in the same project and in ancestor projects for overlapping manifest and effective Nx generation outputs. If one of those output declarations is ambiguous, Go generation is blocked until ownership can be established. A bundle may also remain blocked when a peer's unresolved inputs prevent the plugin from proving output isolation. Tasks with complete and isolated inputs keep their normal caching behavior.
