# Contract examples

Run a demo in a temporary Nx 24.0.0 workspace. Each script installs the plugin archives you supply and fetches its dependencies there. Your application stays unchanged.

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

Use Node.js 24, npm and the tools for your example. Pick **one** source for all archives. For an unpublished build, skip the npm downloads and [use local archives](#test-local-archives).

### Try the published 0.7.0 release

If you need a checkout, get the scripts that match the published packages.

```sh
git clone https://github.com/hao0731/hao-nx-toolkit.git
cd hao-nx-toolkit
git switch --detach v0.7.0
```

From the repository root, download the four small plugin archives directly from npm. This step needs no repository build or dependency installation.

```sh
toolkit_version=0.7.0
artifacts="$(mktemp -d)"
for plugin in openapi openapi-go asyncapi protobuf; do
  npm pack "@hao-nx-toolkit/$plugin@$toolkit_version" --pack-destination "$artifacts"
done
```

### Test local archives

To try 0.8.0 before publication, use the scripts and archives from the same 0.8.0 checkout. Follow the [build and pack steps](../docs/releasing.md#current-fixed-release-group). Keep `artifacts` set to the absolute path of the directory containing the tarballs. In that same shell, select the version and verify the checksums.

```sh
toolkit_version=$(node -p "require('./packages/openapi/package.json').version")
(cd "$artifacts" && shasum -a 256 -c SHA256SUMS)
```

## Run a demo

Pick one command and run it in the same shell so `$artifacts` and `$toolkit_version` still match the files you prepared. The scripts need network access to install dependencies.

```sh
# OpenAPI
sh examples/openapi-only/run.sh "$artifacts/hao-nx-toolkit-openapi-${toolkit_version}.tgz"

# OpenAPI Go
sh examples/openapi-go/run.sh "$artifacts/hao-nx-toolkit-openapi-${toolkit_version}.tgz" "$artifacts/hao-nx-toolkit-openapi-go-${toolkit_version}.tgz"

# AsyncAPI
bash examples/asyncapi-only/smoke.sh "$artifacts/hao-nx-toolkit-asyncapi-${toolkit_version}.tgz"

# Protobuf
sh examples/protobuf-only/run.sh "$artifacts/hao-nx-toolkit-protobuf-${toolkit_version}.tgz"

# Checkout
bash examples/ecommerce-checkout/run.sh "$artifacts/hao-nx-toolkit-asyncapi-${toolkit_version}.tgz" "$artifacts/hao-nx-toolkit-protobuf-${toolkit_version}.tgz"
```

See each example above for expected results. If you downloaded copies from npm just for a demo, you can remove those copies afterwards.
