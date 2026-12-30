# Tools for contract projects

Start with Node.js and a stable version of Nx matching `^23.2.0 || ^24.0.0`. The [examples](../examples/README.md) use Node.js 24 and Nx 24.0.0. For each workflow, install only the tools you need.

| Workflow                                                                     | What the plugin sets up                                                                                          | What you provide                                                                                                 |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [OpenAPI lint and bundle](../packages/openapi/README.md)                     | Redocly CLI 2.97.0 by default                                                                                    | oasdiff 1.46.0 for comparisons, Git for Git baselines                                                            |
| [Go HTTP clients, models and servers](../packages/openapi-go/README.md)      | OpenAPI Go generation targets                                                                                    | OpenAPI plugin, Go with `gofmt`, oapi-codegen 2.9.0                                                              |
| [AsyncAPI events](../packages/asyncapi/README.md)                            | Parser 3.6.6, Bundler 1.1.1, `@asyncapi/diff` 0.6.1, Spectral CLI 6.17.1, Modelina 5.10.1 when generating models | Go or a JDK to compile generated models                                                                          |
| [Protobuf lint and bundle](../packages/protobuf/README.md)                   | Buf 1.76.0                                                                                                       | A single-module Buf v2 workspace with proto3 sources, or use the contract generator                              |
| [Protobuf Go gRPC](../packages/protobuf/README.md#generate-go-grpc-code)     | A Buf template for the Go generators                                                                             | Go, protoc-gen-go 1.36.11, protoc-gen-go-grpc 1.6.1                                                              |
| [Protobuf Java gRPC](../packages/protobuf/README.md#generate-java-grpc-code) | A Buf template for Java messages and gRPC stubs                                                                  | protoc 35.1 and protoc-gen-grpc-java 1.81.0 locally or [in Docker](./protobuf-runtime.md), plus a JDK to compile |

Run the plugin's `doctor` generator to check what Nx can find, for example `pnpm nx g @hao-nx-toolkit/protobuf:doctor`. A missing generator for another language does not prevent you from bundling a contract.

## Install the Go tools

With Go installed, run the commands for your workflow. The examples use Go 1.26.2. These shell commands add Go's binary directory to the current session.

```sh
go_bin="$(go env GOBIN)"
export PATH="${go_bin:-$(go env GOPATH)/bin}:$PATH"

# OpenAPI comparisons
go install github.com/oasdiff/oasdiff@v1.46.0

# OpenAPI Go generation
go install github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0

# Protobuf Go gRPC generation
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
```

## Install the Java generators on macOS arm64

For the [checkout example](../examples/ecommerce-checkout/), install JDK 21 and run the following in the same shell as the demo. On other platforms, choose the corresponding binaries and checksums. See the [Linux x86_64 setup](../tools/contracts-smoke/install-linux-tools.sh) for an example.

```sh
tool_bin="$(mktemp -d)"
(
  curl -fsSL -o "$tool_bin/protoc" \
    https://repo.maven.apache.org/maven2/com/google/protobuf/protoc/4.35.1/protoc-4.35.1-osx-aarch_64.exe || exit 1
  curl -fsSL -o "$tool_bin/protoc-gen-grpc-java" \
    https://repo.maven.apache.org/maven2/io/grpc/protoc-gen-grpc-java/1.81.0/protoc-gen-grpc-java-1.81.0-osx-aarch_64.exe || exit 1
  (
    cd "$tool_bin" || exit 1
    printf '%s\n' \
      'd81c6d9240f7eb8d18d41c6abc9cd6ca7896e370c7b575adfcf2fa1d600727de  protoc' \
      '737e7d52f11af89f39295e8a14e5ccb94582626c81e559137e62df8fc27cd6a4  protoc-gen-grpc-java' \
      | shasum -a 256 -c -
  ) || exit 1
  chmod +x "$tool_bin/protoc" "$tool_bin/protoc-gen-grpc-java"
) && export PATH="$tool_bin:$PATH"
```

## Verify your setup

Run `protoc --version` and check that `command -v protoc-gen-grpc-java`
prints the path to the binary you installed. For Go gRPC, use
`protoc-gen-go --version` and `protoc-gen-go-grpc --version`.

Try the [checkout example](../examples/ecommerce-checkout/) to compile a Go
service and a Java client together. The example includes its own Maven
wrapper. You can also [run a single contract example](../examples/README.md#choose-an-example)
if you only need one protocol.
