# Hao Nx Toolkit

Add API checks, code generation, or dependency rules to an existing Nx workspace. Install only the plugins you need from npm.

**New in 0.9.0** — [See how AsyncAPI checks schemas with `$id` and when a lint policy can warn in CI](./docs/releases/0.9.0.md).

## Choose a plugin

| I want to…                                      | Start here                                                 | First result                                                 |
| ----------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| Check which projects may depend on each other   | [Project Boundary](./packages/project-boundary/README.md)  | A workspace check based on your Nx tags                      |
| Create Go files without an API contract         | [Golang](./packages/golang/README.md)                      | A model, handler, service, repository, or config skeleton    |
| Lint an HTTP API or check for breaking changes  | [OpenAPI](./packages/openapi/README.md)                    | A bundled OpenAPI 3.0.x document                             |
| Generate Go code from an HTTP API               | [OpenAPI Go](./packages/openapi-go/README.md) with OpenAPI | A client, models, or a Chi, standard HTTP, or Echo v5 server |
| Describe events and generate Go or Java models  | [AsyncAPI](./packages/asyncapi/README.md)                  | A bundled AsyncAPI 3.0.0 document                            |
| Check proto3 definitions or generate gRPC stubs | [Protobuf](./packages/protobuf/README.md)                  | A Buf image for comparison or code generation                |

## Try it in your workspace

With Node.js 24 and stable Nx `^23.2.0 || ^24.0.0`, start at the workspace root. Create a small HTTP API and bundle it. Use the package manager that installed the workspace dependencies. The commands use pnpm. In an npm workspace, replace `pnpm nx` with `npx nx` throughout.

```sh
pnpm nx add @hao-nx-toolkit/openapi
pnpm nx g @hao-nx-toolkit/openapi:contract --name=shipping-api
pnpm nx run shipping-api:bundle
```

Open `dist/contracts/shipping-api/openapi.yaml` to see the result. Edit the source files in `contracts/openapi/shipping-api/` and rerun the last command. Nx runs lint before bundling. On Nx 24, a warning about the deprecated custom hasher can appear even when the task succeeds. To use an existing API, follow the [adoption steps](./packages/openapi/README.md#adopt-an-existing-contract) instead of creating the sample.

Prefer a disposable workspace? The [runnable examples](./examples/README.md) can use published or local archives and include a [checkout service with Go and Java](./examples/ecommerce-checkout/).

## Working with contracts

- [Choose the tools for your workflow](./docs/contracts-tools.md). AsyncAPI and Protobuf can each run independently. For Go HTTP generation, install matching releases of OpenAPI and OpenAPI Go.
- [Diagnose contract errors](./docs/contract-diagnostics.md) while keeping unrelated Nx tasks available.
- [Run checks in GitLab CI](./examples/gitlab/README.md), including checks for deleted contracts that affected tasks can miss.

### Decide which contract changes block CI

For the HTTP example, [install oasdiff](./docs/contracts-tools.md#install-the-go-tools). Once the contract exists on `origin/main`, run `pnpm nx run shipping-api:breaking --against=origin/main`. For a new contract, [save a bundle before your first edit](./packages/openapi/README.md#compare-with-a-baseline).

To check a change to an internal API whose consumers deploy with it, try `--policy.mode=warn`. A content break alone then produces a warning and the task succeeds. The default is `enforce`.

To keep the exception on one contract, set `"policy": { "mode": "warn" }` inside its `metadata.<protocol>.breaking` in `project.json`. With the default `policy.source=current`, CLI settings take precedence over project settings, then the plugin's `options.breaking` defaults in `nx.json`. Choose the native rules separately.

| Contract                                                                       | How to change what gets reported                                                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| [OpenAPI](./packages/openapi/README.md#compare-with-a-baseline)                | Set rule severities in an oasdiff file and use `failOn` to select the threshold.                                                                  |
| [AsyncAPI](./packages/asyncapi/README.md#message-and-operation-compatibility)  | Check each operation’s send or receive direction. Use `overrideFile` for explicit rules and `policy.unclassified` for unresolved content changes. |
| [Protobuf](./packages/protobuf/README.md#compatibility-and-contract-inventory) | Select Buf rule categories and exclusions in the contract's `buf.yaml`.                                                                           |

### Use the policy in force before a merge request

Starting with 0.7.0, pin `--policy.source=baseline` and the comparison commit in protected CI. If a project changes `enforce` to `warn`, this comparison still enforces the old policy. A new policy takes effect once its commit becomes the baseline.

Export `NX_BASE` as the trusted, fetched commit SHA. Run [each plugin's deletion check](./examples/gitlab/README.md) separately to catch projects missing from the current graph. Then run the affected checks.

```sh
pnpm nx affected -t breaking --against="$NX_BASE" --policy.source=baseline --format=json \
  '--reportFile=dist/reports/{protocol}/{projectName}.json'
```

The Git baseline supplies `policy.mode` and, for AsyncAPI, `policy.unclassified`. Use `current` with a standalone `baselineFile` or a CLI mode override.

AsyncAPI Git checks can still block changes to the analyzer, tracked override rules or lint policy. Starting in 0.9.0, you can [allow a warning for an unverifiable lint dependency](./docs/asyncapi-governance.md#warn-when-a-lint-policy-cannot-be-verified). Both checks read that option from the current `nx.json`, even with baseline policy. Protect changes to that file, task selection, tool versions and comparison rules in CI.

Read `status` for what changed, `decision` for the policy outcome and `success` for the task result. Warning mode still fails on invalid inputs, tool errors, missing required baselines or failed report writes. Unexplained deletions still fail the inventory check.

## Nx version compatibility

Toolkit **[0.9.0](./docs/releases/0.9.0.md)** was published to npm on **2026-12-30** for all six plugins. It supports stable Nx versions matching `^23.2.0 || ^24.0.0`. The installed packages were tested with Nx 23.2.0, 23.2.1, 23.3.0, and 24.0.0.

| Toolkit                                | Published on npm (Asia/Taipei) | Supported stable Nx versions |
| -------------------------------------- | ------------------------------ | ---------------------------- |
| [0.9.0](./docs/releases/0.9.0.md)      | 2026-12-30                     | `>=23.2.0 <25.0.0`           |
| [0.8.0](./docs/releases/0.8.0.md)      | 2026-12-29                     | `>=23.2.0 <25.0.0`           |
| [0.7.0](./docs/releases/0.7.0.md)      | 2026-12-28                     | `>=23.2.0 <25.0.0`           |
| [0.6.0](./docs/releases/0.6.0.md)      | 2026-12-27                     | `>=23.2.0 <25.0.0`           |
| [0.5.0](./docs/releases/0.5.0.md)      | 2026-12-23                     | `>=23.2.0 <25.0.0`           |
| [0.4.0](./docs/releases/0.4.0.md)      | 2026-12-22                     | `>=23.2.0 <25.0.0`           |
| [0.3.1](./CHANGELOG.md#031-2026-11-22) | 2026-11-22                     | `>=23.2.0 <25.0.0`           |
| [0.3.0](./docs/releases/0.3.0.md)      | 2026-10-23                     | `>=23.2.0 <25.0.0`           |
| [0.2.0](./docs/releases/0.2.0.md)      | 2026-10-18                     | `>=23.2.0 <24.0.0`           |
| [0.1.0](./docs/releases/0.1.0.md)      | 2026-10-17                     | `>=23.2.0 <24.0.0`           |

Releases before 0.4.0 include only Golang and Project Boundary. See the [changelog](./CHANGELOG.md) for upgrade notes and breaking changes.

## License

[MIT](./LICENSE). Each published package includes its own copy of the license.
