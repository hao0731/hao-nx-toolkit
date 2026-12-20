# OpenAPI Go

Generate Go code from OpenAPI contracts in Nx workspaces.

Given a Core contract project named `auth-api`, scaffold a chi Strict Server.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:server --contract=auth-api --package=authserver
```

The generator writes `project.json`, `openapi-go.json`, and native
`oapi-codegen.yaml` under `libs/generated/go/auth-api-server-go`. Choose
`--framework=std-http` for Go's standard HTTP server or `--strict=false`
to omit the Strict Server wrapper.

Keep models enabled for Strict Server and for contracts with references or
parameters. `--strict=false --models=false` is available for an inline
contract without references or parameters. Generated servers were compiled
with oapi-codegen v2.9.0, Go 1.26.2, oapi-codegen runtime v1.10.0, and chi
v5.2.5.

Scaffold separate HTTP client and model packages from the same contract.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:client --contract=auth-api --package=authclient
pnpm nx g @hao-nx-toolkit/openapi-go:models --contract=auth-api --package=authmodels
```

The client configuration generates HTTP client methods and their Go types in
`libs/generated/go/auth-api-client-go/generated/client.gen.go`. The models
configuration writes types only to
`libs/generated/go/auth-api-models-go/generated/models.gen.go`. It sets the
native `output-options.skip-prune` flag so that schemas unused by operations
are included.
