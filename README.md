# Hao Nx Toolkit

A collection of practical Nx plugins for your workspace. Install the plugins you need to extend Nx with tools for everyday monorepo workflows.

## Choose a plugin

| Plugin                             | What it does                                                                                                                  | Documentation                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `@hao-nx-toolkit/project-boundary` | Checks tag-based project dependency boundaries using the Nx project graph, independently of Nx Conformance.                   | [README](./packages/project-boundary/README.md) |
| `@hao-nx-toolkit/golang`           | Generates Go model, config, service, repository, and handler skeletons for framework-free code, Gin, and Echo v5.             | [README](./packages/golang/README.md)           |
| `@hao-nx-toolkit/openapi`          | Lints and bundles OpenAPI contracts and checks compatibility against Git or release baselines.                                | [README](./packages/openapi/README.md)          |
| `@hao-nx-toolkit/openapi-go`       | Generates Go HTTP servers, clients, and models from Core bundles and connects generation to consumer builds and tests.        | [README](./packages/openapi-go/README.md)       |
| `@hao-nx-toolkit/asyncapi`         | Validates and bundles AsyncAPI 3 contracts, checks compatibility, and generates Go and Java models or local template outputs. | [README](./packages/asyncapi/README.md)         |
| `@hao-nx-toolkit/protobuf`         | Validates proto3 modules with Buf v2, compares binary images, and generates Go and Java gRPC stubs.                           | [README](./packages/protobuf/README.md)         |

See each plugin's README for installation, configuration, and usage. Explore the [contract examples](./examples/README.md), including [checkout with generated gRPC stubs and event models](./examples/ecommerce-checkout/), and the [GitLab merge request example](./examples/gitlab/README.md).

AsyncAPI and Protobuf are awaiting their first public npm release. You can
[try them in an isolated workspace](./examples/README.md#asyncapi-and-protobuf)
without changing your application.

### Contract tooling

| Capability          | OpenAPI and OpenAPI Go                       | AsyncAPI                                           | Protobuf                                              |
| ------------------- | -------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| Sources             | OpenAPI documents                            | AsyncAPI 3.0.0 with local YAML and JSON references | One Buf v2 workspace and proto3 module per contract   |
| Bundle output       | OpenAPI document                             | Self-contained YAML document                       | Binary Buf image                                      |
| Generation          | Go HTTP clients, servers, and models         | Go and Java models and local templates             | Go and Java gRPC stubs and custom local Buf templates |
| Comparison baseline | Git or trusted bundle                        | Git or trusted bundle                              | Git or trusted Buf image                              |
| Standalone workflow | [OpenAPI examples](./examples/openapi-only/) | [AsyncAPI example](./examples/asyncapi-only/)      | [Protobuf example](./examples/protobuf-only/)         |

## Nx version compatibility

Hao Nx Toolkit plugins share a single toolkit version. The plugins declare **Nx `^23.2.0 || ^24.0.0`** as their peer range: stable versions `>=23.2.0 <25.0.0`. Prerelease versions are outside this range.

| Hao Nx Toolkit version         | Declared Nx range      | Verified Nx versions                           |
| ------------------------------ | ---------------------- | ---------------------------------------------- |
| `0.3.1` (development)          | `^23.2.0 \|\| ^24.0.0` | `23.2.0`, `23.2.1`, `23.3.0`, `24.0.0` (macOS) |
| `0.3.0` (published 2026-10-23) | `^23.2.0 \|\| ^24.0.0` | `23.2.0`, `23.2.1`, `23.3.0`, `24.0.0`         |
| `0.0.1` (development)          | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`                   |
| `0.1.0` (published 2026-10-17) | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`                   |
| `0.2.0` (published 2026-10-18) | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`                   |

The table lists the versions tested for each release. For the development
version, [CI](https://github.com/hao0731/hao-nx-toolkit/actions/runs/50798766086)
also verified all four listed Nx versions on Linux and npm installation on
Windows. Check the release notes for the plugins included in each version.

## Releases

Version **0.3.0** was published to npm on **2026-10-23 (Asia/Taipei)**. Install [@hao-nx-toolkit/golang@0.3.0](https://www.npmjs.com/package/@hao-nx-toolkit/golang/v/0.3.0) and [@hao-nx-toolkit/project-boundary@0.3.0](https://www.npmjs.com/package/@hao-nx-toolkit/project-boundary/v/0.3.0); both have `latest` set to `0.3.0`.

Read the [0.3.0 release notes](./docs/releases/0.3.0.md) for Nx 24 support, retained Nx 23 compatibility, validation, and dependency-audit limitations. Registry tarballs match the inspected artifacts, and public-registry smoke tests passed on Nx 23.2.0 and 24.0.0.

See the [release guide](./docs/releasing.md), [changelog](./CHANGELOG.md), and [first release notes](./docs/releases/0.1.0.md) for process and history.

## License

[MIT](./LICENSE). Each published package includes its own copy of the license.
