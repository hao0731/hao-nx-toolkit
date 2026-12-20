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

```sh
pnpm nx run-many -t build -p asyncapi,protobuf
artifacts="$(mktemp -d)"
pnpm --dir packages/asyncapi pack --out "$artifacts/asyncapi.tgz"
pnpm --dir packages/protobuf pack --out "$artifacts/protobuf.tgz"
bash examples/asyncapi-only/smoke.sh "$artifacts/asyncapi.tgz"
bash examples/protobuf-only/run.sh "$artifacts/protobuf.tgz"
bash examples/ecommerce-checkout/run.sh "$artifacts/asyncapi.tgz" "$artifacts/protobuf.tgz"
```

The standalone examples run a Go consumer or Go gRPC client in an isolated workspace. Checkout runs the Go order and inventory services and a Java fulfillment consumer, with separate Go and Java RPC tests. For checkout, set `TOOLKIT_E2E_NX_VERSION` to select the exact Nx version. See each example's requirements and cleanup options.

- [AsyncAPI models and Go ports](./asyncapi-only/)
- [Protobuf and Go gRPC](./protobuf-only/)
- [Go and Java checkout](./ecommerce-checkout/)
- [Pinned tool versions and setup](../docs/contracts-tools.md)
