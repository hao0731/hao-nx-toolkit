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

The `plugin` field contains the full package name. The `file` is workspace-relative and `project` is included when the plugin can identify it. Codes begin with `OPENAPI`, `OPENAPI_GO`, `ASYNCAPI`, or `PROTOBUF`. The `GRAPH_MANIFEST` suffix identifies discovery or target inference errors. `GRAPH_INPUT` and `GRAPH_DEPENDENCY` identify problems validating inputs, relationships, or task safety. OpenAPI uses `OPENAPI_GRAPH_BUNDLE_OUTPUT` when a bundle overlaps a generation output. If a discovery error suppresses a generated target, its manifest still reserves the declared output directory. An ambiguous declaration reserves the generated project root. Use the message for the path and repair instructions. An orphan manifest may appear on a diagnostic-only graph node with no generation target.

Contract tasks with blocking diagnostics fail before Nx restores a cached result or the executor writes to disk. A bundle may also remain blocked when a peer's unresolved inputs prevent the plugin from proving output isolation. Tasks with complete and isolated inputs keep their normal caching behavior.
