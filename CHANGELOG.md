## 0.9.0 (unreleased)

- **AsyncAPI** — Keep schema identifiers required by lint. A type break can now be detected with a stable `$id` or alongside a required array with disjoint scalar `oneOf` alternatives.
- **AsyncAPI in CI** — Choose whether `lint-policy-unverifiable` blocks both Git checks. The default remains `fail`. Detected lint policy changes still block CI.
- **OpenAPI Go** — Upgrade the adapter and Core together. The adapter requires Core `^0.9.0`.
- **Golang, Project Boundary and Protobuf** — No configuration changes are required.

See the [0.9.0 upgrade guide](./docs/releases/0.9.0.md).

## 0.8.0 (2026-12-29)

- **AsyncAPI** — Check selected messages, headers, replies, schema constraints and supported bindings in the direction each operation uses them. A change that passed in 0.7.0 can now fail. Use `--shadow=true` to inspect how the analyzer reached its proposal.
- **AsyncAPI in CI** — Git comparisons flag changes to the active analyzer and tracked override rules even in warning mode. Use a saved bundle to compare content under different settings.
- **OpenAPI Go** — Upgrade the adapter and OpenAPI Core together. The adapter requires Core `^0.8.0`.
- **Golang, Project Boundary and Protobuf** — Existing configurations continue to work.

See the [0.8.0 upgrade guide](./docs/releases/0.8.0.md).

## 0.7.0 (2026-12-28)

- **AsyncAPI** — Check payload changes by operation direction. The built-in analyzer is on by default. Use `payloadAnalyzer=none` to keep 0.6.0 classifications ([#27](https://github.com/hao0731/hao-nx-toolkit/issues/27)).
- **Contract policy** — Pin `--policy.source=baseline` in protected CI for OpenAPI, AsyncAPI and Protobuf. Reports show where each policy value came from. The default is `current` ([#28](https://github.com/hao0731/hao-nx-toolkit/issues/28)).
- **OpenAPI Go** — Upgrade the adapter and OpenAPI together. The adapter expects Core `^0.7.0`.
- **Golang and Project Boundary** — The version advances with the group. Existing settings still apply.

See the [0.7.0 upgrade guide](./docs/releases/0.7.0.md).

## 0.6.0 (2026-12-27)

- **Compatibility checks** — Choose whether breaking findings block CI or produce warnings for OpenAPI, AsyncAPI and Protobuf. Reports include the effective policy, decision and task outcome ([#22](https://github.com/hao0731/hao-nx-toolkit/issues/22)).
- **AsyncAPI migration** — Rerun `pnpm nx g @hao-nx-toolkit/asyncapi:init` to install `@asyncapi/diff@0.6.1`. Native classifications and paths replace the previous comparator's rule IDs. Unclassified changes fail by default.
- **OpenAPI Go** — Upgrade OpenAPI and its Go adapter together. The adapter's OpenAPI peer range is `^0.6.0`.
- **Golang and Project Boundary** — The version advances with the other plugins. Existing settings still apply.

See the [upgrade guide](./docs/releases/0.6.0.md).

## 0.5.0 (2026-12-23)

### Features

- **Contracts** — Opt into `onGraphError: "report"` to keep the Nx graph usable when a contract is broken. Run the uncached `check-graph` executor in CI to check all participating projects ([#14](https://github.com/hao0731/hao-nx-toolkit/issues/14)).
- **OpenAPI Go** — Set `source: "entry"` to preserve local references and reuse shared Go types with native import mappings ([#15](https://github.com/hao0731/hao-nx-toolkit/issues/15)). Generate Echo v5 servers with strict or non-strict handlers ([#18](https://github.com/hao0731/hao-nx-toolkit/issues/18)).
- **Protobuf** — Run Buf with Docker Buildx using a build context and local export on a separate Docker host ([#16](https://github.com/hao0731/hao-nx-toolkit/issues/16)).

### Fixes

- **AsyncAPI** — Allow template filenames with multiple dots, such as `events.v1.gen.go`, while retaining path and collision checks ([#17](https://github.com/hao0731/hao-nx-toolkit/issues/17)).

See the [upgrade and validation notes](./docs/releases/0.5.0.md).

## 0.4.0 (2026-12-22)

### 🚀 Features

- **openapi:** Create, adopt, lint, and bundle OpenAPI 3.0.x contracts. Check compatibility against Git history or a release artifact ([#11](https://github.com/hao0731/hao-nx-toolkit/pull/11)).
- **openapi-go:** Generate Go servers, clients, and models from bundles and connect generation to Nx build and test targets.
- **asyncapi:** Validate and bundle AsyncAPI 3.0.0 contracts and generate Go and Java models ([#12](https://github.com/hao0731/hao-nx-toolkit/pull/12)).
- **protobuf:** Check proto3 contracts with Buf v2 and generate Go and Java gRPC stubs ([#12](https://github.com/hao0731/hao-nx-toolkit/pull/12)).

### Packaging

- Publish compiled entry points for Golang and the four contract plugins when consumers enable the `@org/source` condition. See the [release notes](./docs/releases/0.4.0.md).

## 0.3.1 (2026-11-22)

### 🩹 Fixes

- **project-boundary:** resolve the packed plugin under @org/source ([#9](https://github.com/hao0731/hao-nx-toolkit/pull/9))

### ❤️ Thank You

- hao0731 @hao0731

## 0.3.0 (2026-10-23)

See the [release notes](./docs/releases/0.3.0.md) for validation and dependency-audit limitations.

### 🚀 Features

- support Nx 24 while retaining Nx 23 compatibility ([6b3c9f2](https://github.com/hao0731/hao-nx-toolkit/commit/6b3c9f2))

### ❤️ Thank You

- hao0731

## 0.2.0 (2026-10-18)

Published to npm on 2026-10-18 (Asia/Taipei). The registry tarballs match the audited artifacts and the registry consumer smoke test passed. See the [release notes](./docs/releases/0.2.0.md) for the dependency-audit limitation.

### 🚀 Features

- ⚠️ **project-boundary:** infer boundary targets from root configuration ([#8](https://github.com/hao0731/hao-nx-toolkit/pull/8))

### ⚠️ Breaking Changes

- **project-boundary:** targets are inferred from root plugin registration instead of written to each project. Existing target declarations are not migrated or removed and may override inference. Run the full workspace check in CI to catch uncovered projects; affected checks can skip projects without an inferred target.

Both packages share version `0.2.0`; Golang generator behavior is unchanged. See the [release notes](./docs/releases/0.2.0.md) for setup and compatibility.

### ❤️ Thank You

- hao0731 @hao0731

## 0.1.0 (2026-10-17)

Published to npm on 2026-10-17 (Asia/Taipei): [@hao-nx-toolkit/golang@0.1.0](https://www.npmjs.com/package/@hao-nx-toolkit/golang/v/0.1.0) and [@hao-nx-toolkit/project-boundary@0.1.0](https://www.npmjs.com/package/@hao-nx-toolkit/project-boundary/v/0.1.0).

### 🚀 Features

- add tag-based project boundary checks with native affected support ([#1](https://github.com/hao0731/hao-nx-toolkit/pull/1))
- add publishable Golang handler generator ([#2](https://github.com/hao0731/hao-nx-toolkit/pull/2))
- **golang:** add service, repository, and config generators ([#3](https://github.com/hao0731/hao-nx-toolkit/pull/3))
- **golang:** add model generator with optional factory ([#4](https://github.com/hao0731/hao-nx-toolkit/pull/4))

### Compatibility and packaging

- Both plugins declare Nx `^23.2.0` (stable `>=23.2.0 <24.0.0`), with installed-package E2E verified on `23.2.0`, `23.2.1`, and `23.3.0`.
- Project Boundary isolates target-default integration through `@nx/devkit/internal`; this remains an internal API dependency guarded by the version matrix.
- Packages include MIT licensing, npm metadata, and public registry settings; repository builds and `@nx/devkit` stay pinned to `23.2.0`. ([#5](https://github.com/hao0731/hao-nx-toolkit/pull/5))

See the [release notes](./docs/releases/0.1.0.md) for scope and limitations. The public [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.1.0) includes the two verified tarballs and `SHA256SUMS`; the pushed tag identifies main commit `ac01c48`, which adds publication-status documentation to the artifact build commit.

### Publication verification

Registry downloads are byte-identical to the audited tarballs built from artifact build commit [`615a781`](https://github.com/hao0731/hao-nx-toolkit/commit/615a781bbae0092367822fd48108f03d63f93876). A strict-peer public-registry install and smoke test passed on Nx 23.2.0, including package entrypoints, Go model generation and compilation, and boundary initialization. Workspace and per-project boundary checks passed; the workspace JSON report recorded `success: true`, no violations, and no errors. Before publication, 199 unit tests and 78 installed-package E2E checks passed across Nx 23.2.0, 23.2.1, and 23.3.0; this matrix is separate from the registry smoke test.

### ❤️ Thank You

- hao0731 @hao0731
