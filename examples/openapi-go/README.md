# Generated Go server and client

Put Go 1.26.2 and oapi-codegen 2.9.0 on PATH. [Prepare the example packages](../README.md#prepare-the-example-packages), then run this command from the repository root in the same shell.

```sh
sh examples/openapi-go/run.sh \
  "$artifacts/hao-nx-toolkit-openapi-${toolkit_version}.tgz" \
  "$artifacts/hao-nx-toolkit-openapi-go-${toolkit_version}.tgz"
```

The script prints the temporary workspace path. The storefront requests a shipping quote from `shipping-service` using `POST /shipping/quotes`. The demo adopts a single contract and generates a chi Strict Server and HTTP client in ephemeral mode.

Running `shipping-service:build` first schedules lint, bundle, and server generation. Then `storefront:test` starts an in-process HTTP server and calls it with the generated client. Postal code `02108` returns a quote of 499 US cents. An invalid postal code returns HTTP 400 with the message `invalid postal code`.
