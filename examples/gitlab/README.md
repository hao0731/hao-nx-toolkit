# GitLab merge request checks

Copy [.gitlab-ci.yml](./.gitlab-ci.yml) into the consumer workspace or include it from the consumer's GitLab pipeline configuration. The example expects a GitLab merge request pipeline and a commit checkout matching `CI_COMMIT_SHA`. It retrieves full history and verifies that the merge request base commit exists locally.

- Set `OPENAPI_CI_IMAGE` to a pinned image containing Git, Node.js 24, pnpm 11.20.0, and oasdiff 1.46.0. For workspaces using the Go adapter include Go 1.26.2 and oapi-codegen 2.9.0. Redocly 2.97.0 comes from the consumer's locked workspace dependencies.
- Run `pnpm nx g @hao-nx-toolkit/openapi:init --governance=true` and commit the governance project before adopting the job. Use a trusted Git baseline that already contains the initial inventory of existing contracts. For early adoption without historical Core configuration, compare against a trusted artifact until the baseline contains that inventory.
- Ensure installation hooks leave generated files intact. The job runs deletion and drift checks before build and test can regenerate committed outputs.
- Match the target names and filters to your workspace. The template uses the default target names. Core-only workspaces can remove the drift step.
- The example uses `skip-new` to allow a verified new contract. Remove the override to require a baseline for each contract. Store production compatibility baselines separately when they differ from the merge request base.

The job always collects any JSON breaking reports under `dist/openapi-reports/`, including reports from failing comparisons. GitLab retains task diagnostics in the job log.
