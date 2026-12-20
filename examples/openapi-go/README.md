# Generated Go server and client

Put Go 1.26.2 and oapi-codegen 2.9.0 on PATH and [pack both plugins](../README.md). Run this from the repository root with the pack paths printed by pnpm.

```sh
sh examples/openapi-go/run.sh \
  /path/to/hao-nx-toolkit-openapi-0.3.1.tgz \
  /path/to/hao-nx-toolkit-openapi-go-0.3.1.tgz
```

The storefront requests a shipping quote from `shipping-service` using `POST /shipping/quotes`. The demo adopts a single contract and generates a chi Strict Server and HTTP client in ephemeral mode.

Running `shipping-service:build` first schedules lint, bundle, and server generation. Then `storefront:test` starts an in-process HTTP server and calls it with the generated client. Postal code `02108` returns a quote of 499 US cents. An invalid postal code returns HTTP 400 with the message `invalid postal code`.
