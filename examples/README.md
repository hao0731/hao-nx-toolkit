# OpenAPI examples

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
