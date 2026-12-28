# Inventory RPC with Protobuf

Use a generated Go gRPC client to reserve inventory and see how the server
handles invalid quantities and insufficient stock. You need Node.js 24, npm
and Go 1.26.2.

[Prepare the example packages](../README.md#prepare-the-example-packages).
In the same shell, make sure your Go binary directory is on `PATH` and run

```sh
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
sh examples/protobuf-only/run.sh "$artifacts/hao-nx-toolkit-protobuf-${toolkit_version}.tgz"
```

The script prints the temporary workspace path. It installs Nx 24.0.0 from npm and the local plugin archive. The plugin initializes workspace-local Buf 1.76.0. Buf builds the inventory image, generates the Go source, and checks that the generated files match. The Go test starts an isolated loopback server per request. Expect a reservation and three available units for a valid request, `FAILED_PRECONDITION` for insufficient stock, and `INVALID_ARGUMENT` for zero or negative quantities.

Remove the printed temporary directory after inspecting the results.
To try the same RPC from Java, follow the [checkout example](../ecommerce-checkout/).
