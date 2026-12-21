# Contract examples

## OpenAPI

Use these examples with built package tarballs in a disposable Nx workspace. From the repository root, run the commands below with Node.js 24 and pnpm 11.20.0. Set an absolute output directory for the archives.

```sh
pnpm install --frozen-lockfile
pnpm nx run-many -t build -p openapi,openapi-go
artifacts=$(mktemp -d)
pnpm --dir packages/openapi pack --pack-destination "$artifacts"
pnpm --dir packages/openapi-go pack --pack-destination "$artifacts"
```

- [Core alone](./openapi-only/) exercises lint, bundle, and artifact compatibility without a Go toolchain.
- [Go code generation](./openapi-go/) builds a consumer from a clean workspace and requests a shipping quote with the generated HTTP client.
- [GitLab merge requests](./gitlab/) checks contract removal, compatibility and committed generation drift before building.

Both shell demos accept the absolute or current-directory-relative paths to the archives. They print where they created the demo workspace so you can inspect the result. The examples install third-party dependencies and need access to the configured npm and Go module registries.

## AsyncAPI and Protobuf

Choose a workflow and check its prerequisites. See the [tool versions and installation guide](../docs/contracts-tools.md) for setup details.

- [AsyncAPI and Go](./asyncapi-only/) builds a consumer using generated event models.
- [Protobuf and Go](./protobuf-only/) tests inventory reservations over gRPC.
- [Checkout](./ecommerce-checkout/) connects a Go order service to inventory over gRPC and sends order events to a Java consumer.

### Prepare the example packages

The scripts install the plugins in temporary Nx workspaces. To try the examples
before the first npm release, run these commands from a checkout of this
repository with Node.js 24 and pnpm 11.20.0. Keep the same shell open so the
example commands can find `$artifacts`.

```sh
pnpm install --frozen-lockfile
pnpm nx run-many -t build -p asyncapi,protobuf
artifacts="$(mktemp -d)"
pnpm --dir packages/asyncapi pack --out "$artifacts/asyncapi.tgz"
pnpm --dir packages/protobuf pack --out "$artifacts/protobuf.tgz"
```

Return to your chosen example and run its script from the repository root.
You can delete the directory printed by `echo "$artifacts"` when you finish.
