# Workspace setup

Use project-specific commands and private build outputs. Adapt this `environment` fragment for pnpm/Nx.

```json
{
  "pnpm": true,
  "tools": {"node":"22.20.0","pnpm":"10.28.0"},
  "maxConcurrentBootstrap": 1,
  "timeoutSeconds": 300,
  "bootstrap": [["node","generate.cjs"]],
  "verify": [["pnpm","exec","nx","show","projects"]],
  "generated": ["packages/a/generated/id.cjs"],
  "managedPaths": ["packages/a/generated","packages/a/output",".nx"]
}
```

- Pin trimmed `--version` output. Node and pnpm allow an optional `v` prefix. Reconcile version files, engines, lockfiles, workspace and `packageManager` (`pnpm@X.Y.Z`).
- With tracked `package.json` and `pnpm-lock.yaml` and no custom bootstrap, `trustProject` enables frozen clone-or-copy installation by default. For custom setup add `pnpm:true` to install first. Require explicit network authorization or use `offline:true` with a populated store. Verify imports, native modules and generated files. Review setup before `rebuild:true` for dependency changes.
- Use `{project}` only for per-worker commands when the task ID names a project. Supply `requiredEnvNames` as names only.
- List only disposable ignored directories under `managedPaths`. Keep caches outside frozen `node_modules`. Unknown files and dependency changes prevent [cleanup](recovery.md#recovery-inputs).
- Reserve fixed ports and shared services in `environment.resources` for the run or `task.resources` through verification. Use consistent keys across branches. Namespace services by `AIL_WORKER`, stop them on exit and limit inner parallelism. The registry is local. Isolate external databases and volumes and clean them separately.
