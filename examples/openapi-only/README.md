# Core without Go

Put oasdiff 1.46.0 on PATH. [Prepare the example packages](../README.md#prepare-the-example-packages), then run this command from the repository root in the same shell.

```sh
sh examples/openapi-only/run.sh "$artifacts/hao-nx-toolkit-openapi-${toolkit_version}.tgz"
```

The script prints the temporary workspace path. It creates a modular contract, runs its lint and bundle tasks, saves that bundle as an example baseline, and writes a passing JSON report to `dist/reports/shipping-api.json`. It uses Nx 24.0.0 and Redocly 2.97.0. In a real workflow, use a bundle from an earlier release or [compare against a Git commit](../../packages/openapi/README.md#compare-with-a-baseline).
