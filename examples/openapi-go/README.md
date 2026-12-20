# Generated Go server and client

Put Go 1.26.2 and oapi-codegen 2.9.0 on PATH and [pack both plugins](../README.md). Run this from the repository root with the pack paths printed by pnpm.

```sh
sh examples/openapi-go/run.sh \
  /path/to/hao-nx-toolkit-openapi-0.3.1.tgz \
  /path/to/hao-nx-toolkit-openapi-go-0.3.1.tgz
```

The demo adopts one contract and scaffolds a chi Strict Server and an HTTP client in ephemeral mode. The first `auth-service:build` schedules lint, bundle, and Server generation on demand. The `sidecar:test` target uses both packages for an in-process HTTP test. Its generated client decodes a successful exchange and checks the handler's error response. All token values in the example are fixtures.
