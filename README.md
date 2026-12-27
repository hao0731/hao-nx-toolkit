# Hao Nx Toolkit

Add API checks, code generation, or dependency rules to an existing Nx workspace. Install only the plugins you need from npm.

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

From the root of an Nx workspace, create a small HTTP API and bundle it. The commands use pnpm. With npm, replace `pnpm nx` with `npx nx`.

```sh
pnpm nx add @hao-nx-toolkit/openapi
pnpm nx g @hao-nx-toolkit/openapi:contract --name=shipping-api
pnpm nx run shipping-api:bundle
```

Open `dist/contracts/shipping-api/openapi.yaml` to see the result. Edit the source files in `contracts/openapi/shipping-api/` and rerun the last command. Nx runs lint before bundling. On Nx 24, a warning about the deprecated custom hasher can appear even when the task succeeds. To use an existing API, follow the [adoption steps](./packages/openapi/README.md#adopt-an-existing-contract) instead of creating the sample.

Prefer a disposable workspace? The [runnable examples](./examples/README.md) use published packages and include a [checkout service with Go and Java](./examples/ecommerce-checkout/).

## Working with contracts

- [Choose the tools for your workflow](./docs/contracts-tools.md). AsyncAPI and Protobuf can each run independently. For Go HTTP generation, install matching releases of OpenAPI and OpenAPI Go.
- [Diagnose contract errors](./docs/contract-diagnostics.md) while keeping unrelated Nx tasks available.
- [Run checks in GitLab CI](./examples/gitlab/README.md), including checks for deleted contracts that affected tasks can miss.

### Decide which contract changes block CI

With the default target names, run `pnpm nx run shipping-api:breaking --against=origin/main` once the contract exists on that branch. To check a change to an internal API whose consumers deploy with it, try `--policy.mode=warn`. This keeps breaking findings in the report and lets the task succeed with a warning. The default is `enforce`.

To keep the exception on one contract, set `"policy": { "mode": "warn" }` inside its `metadata.<protocol>.breaking` in `project.json`. CLI settings take precedence over project settings, then the plugin's `options.breaking` defaults in `nx.json`. Choose the native rules separately.

| Contract                                                                       | How to change what gets reported                                                                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| [OpenAPI](./packages/openapi/README.md#compare-with-a-baseline)                | Set rule severities in an oasdiff file and use `failOn` to select the threshold.                                         |
| [AsyncAPI](./packages/asyncapi/README.md#native-asyncapi-classifications)      | Override classifications in an AsyncAPI Diff file. Use `policy.unclassified` to handle changes the tool cannot classify. |
| [Protobuf](./packages/protobuf/README.md#compatibility-and-contract-inventory) | Select Buf rule categories and exclusions in the contract's `buf.yaml`.                                                  |

In CI, set `NX_BASE` to the comparison commit and fetch its history. Run each plugin's `check-deletions` task separately to catch contracts missing from the current graph. Then run the affected checks.

```sh
pnpm nx affected -t breaking --against="$NX_BASE" --format=json \
  '--reportFile=dist/reports/{protocol}/{projectName}.json'
```

Read `status` for what changed, `decision` for the policy outcome and `success` for the task result. Warning mode still fails on invalid inputs, tool errors, missing required baselines or failed report writes. Unexplained deletions still fail the inventory check.

## Nx version compatibility

See the [0.6.0 upgrade guide](./docs/releases/0.6.0.md) before switching AsyncAPI comparisons to the official diff engine.

Toolkit **[0.6.0](./docs/releases/0.6.0.md)** was published to npm on **2026-12-27** for all six plugins. It supports stable Nx versions matching `^23.2.0 || ^24.0.0`. The installed packages were tested with Nx 23.2.0, 23.2.1, 23.3.0, and 24.0.0.

| Toolkit                                | Published on npm (Asia/Taipei) | Supported stable Nx versions |
| -------------------------------------- | ------------------------------ | ---------------------------- |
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
