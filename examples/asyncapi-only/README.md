## AsyncAPI and a Go consumer

Build and pack the plugin from the toolkit root.

```sh
pnpm nx build asyncapi
pnpm --dir packages/asyncapi pack --pack-destination /absolute/path/to/artifacts
```

Run the example with Node.js 24, npm, Go 1.26.2, and the local package archive.

```sh
bash examples/asyncapi-only/smoke.sh /absolute/path/to/hao-nx-toolkit-asyncapi-0.3.1.tgz
```

The script creates an isolated npm workspace using Nx 24.0.0. Plugin initialization
installs the pinned [AsyncAPI tools](../../docs/contracts-tools.md). The script
generates a modular AsyncAPI contract and configures the Go consumer's build and
test targets. Both use Go models in the ignored output directory, which Nx
generates before the consumer runs.

On success the script prints `AsyncAPI bundle generated and shipping-consumer compiled.`
The temporary workspace is removed when the script exits.

See [the local Go ports template](templates/go-ports/) for generating publisher
and handler interfaces from a contract with explicitly declared operations.
