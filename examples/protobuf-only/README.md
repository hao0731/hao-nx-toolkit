# Inventory RPC with Protobuf

Build and pack the plugin from this repository. Use Node 24, npm, and Go 1.26.2. Put the pinned Go Protobuf and gRPC generators on PATH.

```sh
pnpm nx build protobuf
pnpm --dir packages/protobuf pack --pack-destination /absolute/path/to/artifacts
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
sh examples/protobuf-only/run.sh /absolute/path/to/artifacts/hao-nx-toolkit-protobuf-0.3.1.tgz
```

The script prints the temporary workspace path. It installs Nx 24.0.0 from npm and the local plugin archive. The plugin initializes workspace-local Buf 1.76.0. Buf builds the inventory image, generates the Go source, and checks that the generated files match. The Go test starts an isolated loopback server per request. Expect a reservation and three available units for a valid request, `FAILED_PRECONDITION` for insufficient stock, and `INVALID_ARGUMENT` for zero or negative quantities.

The installed-package E2E also generates and compiles the Java client from the Buf image when `TOOLKIT_E2E_JAVA_GRPC=1` and the pinned Java tools are available. It exercises the same cases through a separate server for each request. See the repository's contract tool compatibility guide for versions and installation details.

Remove the printed temporary directory after inspecting the results.
