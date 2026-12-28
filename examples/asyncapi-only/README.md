# AsyncAPI and a Go consumer

See how Nx generates Go models from an event contract before building and
testing a service. You need Node.js 24, npm and Go 1.26.2.

[Prepare the example packages](../README.md#prepare-the-example-packages),
then run this command in the same shell.

```sh
bash examples/asyncapi-only/smoke.sh "$artifacts/hao-nx-toolkit-asyncapi-${toolkit_version}.tgz"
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
