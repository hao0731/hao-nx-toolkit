# Core without Go

Put oasdiff 1.46.0 on PATH and [pack Core](../README.md). Run this from the repository root with the pack path printed by pnpm.

```sh
sh examples/openapi-only/run.sh /path/to/hao-nx-toolkit-openapi-0.5.0.tgz
```

The script creates a modular contract, runs its lint and bundle tasks, saves that bundle as an example baseline, and writes a passing JSON report to `dist/reports/shipping-api.json`. It uses Nx 24.0.0 and Redocly 2.97.0. In a real workflow, use a bundle from an earlier release or [compare against a Git commit](../../packages/openapi/README.md#compare-with-a-baseline).
