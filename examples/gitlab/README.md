# GitLab merge request checks

These templates use the baseline policy available since Toolkit 0.7.0. Keep the job definition and the source
of `NX_BASE` under trusted CI control. Both templates pass the merge request
base to `--against` and use `--policy.source=baseline` for content comparisons.
A project changing `enforce` to `warn` must still pass the policy at the base.
Protect task selection, binaries, analyzer settings and native rules separately.

AsyncAPI and Protobuf also compare renamed contracts during `check-deletions`.
OpenAPI checks the inventory there and applies the policy in `breaking`.
For a standalone `baselineFile`, use `--policy.source=current` on `breaking`.
Keep the independent Git inventory check.

Since AsyncAPI 0.8.0, the Git checks also compare the effective analyzer
and tracked override rules. A change to these settings can fail the job
even if content findings only warn. Review the
[compatibility settings](../../docs/asyncapi-governance.md) before changing
the job or a contract’s configuration.

From 0.9.0, protect changes to the AsyncAPI plugin registration in
`nx.json` as well. Both Git checks read `breaking.governance.lintPolicyUnverifiable`
from the current registration's `options`, even with `--policy.source=baseline`.
The default is `fail`. Choose `warn` only if you accept a review without
blocking CI when unchanged lint rules depend on code the checks cannot compare.

## OpenAPI

Copy [.gitlab-ci.yml](./.gitlab-ci.yml) into your workspace or include it in your GitLab pipeline. The example expects a GitLab merge request pipeline and a commit checkout matching `CI_COMMIT_SHA`. It retrieves full history and verifies that the merge request base commit exists locally.

- Set `OPENAPI_CI_IMAGE` to a pinned image containing Git, Node.js 24, pnpm 11.20.0, and oasdiff 1.46.0. For workspaces using the Go adapter include Go 1.26.2 and oapi-codegen 2.9.0. Redocly 2.97.0 comes from the consumer's locked workspace dependencies.
- Run `pnpm nx g @hao-nx-toolkit/openapi:init --governance=true` and commit the governance project before adopting the job. Use a trusted Git baseline that already contains the initial inventory of existing contracts. For early adoption without historical Core configuration, compare against a trusted artifact until the baseline contains that inventory.
- Ensure installation hooks leave generated files intact. The job runs deletion and drift checks before build and test can regenerate committed outputs.
- Match the target names and filters to your workspace. The template uses the default target names. Core-only workspaces can remove the drift step.
- The example uses `skip-new` to allow a verified new contract. Remove the override to require a baseline for each contract. Store production compatibility baselines separately when they differ from the merge request base.

The job always collects any JSON breaking reports under `dist/openapi-reports/`, including reports from failing comparisons. GitLab retains task diagnostics in the job log.

## AsyncAPI and Protobuf

Use [contracts.gitlab-ci.yml](./contracts.gitlab-ci.yml) if your workspace uses both plugins. Set
`CONTRACTS_CI_IMAGE` to a pinned image with Git, Node.js 24 and pnpm 11.20.0.
Include the pinned Go or Java generators required by your contracts. The locked
workspace dependencies provide the AsyncAPI tooling and Buf.

Enable both governance projects with each plugin's `:init --governance=true`
before using the job. The merge request base must contain a trusted inventory.
Require a baseline by default. Use `--onMissingBaseline=skip-new` only after
establishing a complete inventory. For first adoption, compare to a trusted
local artifact when a usable Git baseline is unavailable.

The example uses the default target names. Adapt the targets and restrict the
project selection if other tools use the same names. Run governance and drift
checks before build or test can regenerate committed outputs. Installation
hooks must leave generated files intact. The job retains JSON reports under
`dist/contract-reports/`, with separate directories for each protocol and
for governance. The job stops at the first failed command. Only reports
written before it stops are available as artifacts.
