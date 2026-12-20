# Hao Nx Toolkit

A collection of practical Nx plugins for your workspace. Install the plugins you need to extend Nx with tools for everyday monorepo workflows.

## Available plugins

| Plugin                             | What it does                                                                                                           | Documentation                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `@hao-nx-toolkit/project-boundary` | Checks tag-based project dependency boundaries using the Nx project graph, independently of Nx Conformance.            | [README](./packages/project-boundary/README.md) |
| `@hao-nx-toolkit/golang`           | Generates Go model, config, service, repository, and handler skeletons for framework-free code, Gin, and Echo v5.      | [README](./packages/golang/README.md)           |
| `@hao-nx-toolkit/openapi`          | Lints and bundles OpenAPI contracts and checks compatibility against Git or release baselines.                         | [README](./packages/openapi/README.md)          |
| `@hao-nx-toolkit/openapi-go`       | Generates Go HTTP servers, clients, and models from Core bundles and connects generation to consumer builds and tests. | [README](./packages/openapi-go/README.md)       |

See each plugin's README for installation, configuration, and usage. The OpenAPI packages also have [runnable tarball examples](./examples/README.md) and a [GitLab merge request example](./examples/gitlab/README.md).

## Nx version compatibility

Hao Nx Toolkit plugins share a single toolkit version. The plugins declare **Nx `^23.2.0 || ^24.0.0`** as their peer range: stable versions `>=23.2.0 <25.0.0`. Prerelease versions are outside this range.

| Hao Nx Toolkit version         | Declared Nx range      | Verified Nx versions                   |
| ------------------------------ | ---------------------- | -------------------------------------- |
| `0.3.0` (published 2026-10-23) | `^23.2.0 \|\| ^24.0.0` | `23.2.0`, `23.2.1`, `23.3.0`, `24.0.0` |
| `0.0.1` (development)          | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`           |
| `0.1.0` (published 2026-10-17) | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`           |
| `0.2.0` (published 2026-10-18) | `^23.2.0`              | `23.2.0`, `23.2.1`, `23.3.0`           |

The published entries record compatibility for the packages released at the time. The current GitHub Actions workflow runs the five installed-package suites on Linux against Nx 23.2.0, 23.2.1, 23.3.0, and 24.0.0. It also runs an OpenAPI npm smoke job on Windows. Other stable versions in the declared range are eligible for installation, but add them to the matrix and pass the checks before describing them as verified. Repository development, builds, and the plugins' `@nx/devkit` dependency remain pinned to the Nx 24.0.0 baseline.

## Releases

Version **0.3.0** was published to npm on **2026-10-23 (Asia/Taipei)**. Install [@hao-nx-toolkit/golang@0.3.0](https://www.npmjs.com/package/@hao-nx-toolkit/golang/v/0.3.0) and [@hao-nx-toolkit/project-boundary@0.3.0](https://www.npmjs.com/package/@hao-nx-toolkit/project-boundary/v/0.3.0); both have `latest` set to `0.3.0`.

Read the [0.3.0 release notes](./docs/releases/0.3.0.md) for Nx 24 support, retained Nx 23 compatibility, validation, and dependency-audit limitations. Registry tarballs match the inspected artifacts, and public-registry smoke tests passed on Nx 23.2.0 and 24.0.0.

See the [release guide](./docs/releasing.md), [changelog](./CHANGELOG.md), and [first release notes](./docs/releases/0.1.0.md) for process and history.

## License

[MIT](./LICENSE). Each published package includes its own copy of the license.
