# Contract examples

Run a demo in a temporary Nx 24.0.0 workspace. Each script installs published plugins and dependencies there. Your application stays unchanged.

## Choose an example

| Example                           | What you can verify                                         | Extra tools on `PATH`                                       |
| --------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| [OpenAPI](./openapi-only/)        | Lint a contract, bundle it, and compare it with a baseline  | pnpm 11.20.0, oasdiff 1.46.0                                |
| [OpenAPI Go](./openapi-go/)       | Call a generated Go server with a generated client          | pnpm 11.20.0, Go 1.26.2, oapi-codegen 2.9.0                 |
| [AsyncAPI](./asyncapi-only/)      | Compile a Go service with generated event models            | Go 1.26.2                                                   |
| [Protobuf](./protobuf-only/)      | Reserve inventory over gRPC and check error responses       | Go 1.26.2 and the two Go generators listed in the example   |
| [Checkout](./ecommerce-checkout/) | Reserve stock over gRPC in Go and process the event in Java | Go 1.26.2, JDK 21, protoc 35.1, protoc-gen-grpc-java 1.81.0 |

See the [tool setup guide](../docs/contracts-tools.md) for installation commands. To add checks to a pipeline, see the [GitLab merge request examples](./gitlab/).

## Prepare the example packages

Use a shell with Node.js 24, npm and the tools for your example. If you do not have a checkout, get the scripts for this release. Use the commands on this page with the scripts from the release commit.

```sh
git clone https://github.com/hao0731/hao-nx-toolkit.git
cd hao-nx-toolkit
git switch --detach 00e3bea410535e07fa6686e91a053b752d6d73e6
```

From the repository root, download the four small plugin archives directly from npm. This step needs no repository build or dependency installation.

```sh
artifacts="$(mktemp -d)"
for plugin in openapi openapi-go asyncapi protobuf; do
  npm pack "@hao-nx-toolkit/$plugin@0.6.0" --pack-destination "$artifacts"
done
```

## Run a demo

Pick one command and run it in the same shell so `$artifacts` still points to your downloads. The scripts need network access to install dependencies.

```sh
# OpenAPI
sh examples/openapi-only/run.sh "$artifacts/hao-nx-toolkit-openapi-0.6.0.tgz"

# OpenAPI Go
sh examples/openapi-go/run.sh "$artifacts/hao-nx-toolkit-openapi-0.6.0.tgz" "$artifacts/hao-nx-toolkit-openapi-go-0.6.0.tgz"

# AsyncAPI
bash examples/asyncapi-only/smoke.sh "$artifacts/hao-nx-toolkit-asyncapi-0.6.0.tgz"

# Protobuf
sh examples/protobuf-only/run.sh "$artifacts/hao-nx-toolkit-protobuf-0.6.0.tgz"

# Checkout
bash examples/ecommerce-checkout/run.sh "$artifacts/hao-nx-toolkit-asyncapi-0.6.0.tgz" "$artifacts/hao-nx-toolkit-protobuf-0.6.0.tgz"
```

See each example above for expected results. You can delete the directory printed by `echo "$artifacts"` after the demos finish.
