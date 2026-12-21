# Java codegen Docker fixture

Prepare the image on a Linux amd64 or arm64 Docker daemon. The script needs
access to npm, Maven Central, and Docker Hub during preparation. It checks the
downloaded executables against pinned SHA-256 digests and uses a pinned base
image. Generation uses the already prepared image.

```sh
bash e2e/protobuf-e2e/runtime-fixtures/prepare-image.sh --tag toolkit-buf-java-fixture:local
```

The image contains Buf 1.76.0, protoc 35.1, and protoc-gen-grpc-java 1.81.0.
Its default entrypoint runs the gRPC plugin. To run the entire generation
process in the image, override the entrypoint to `/usr/local/bin/buf`.
All three executables are in `/usr/local/bin`.

With Buf 1.76.0 and protoc 35.1 available on the host PATH, run the independent
comparison. It uses the stock Buf CLI to generate the inventory service twice
and compares all Java output bytes.

```sh
bash e2e/protobuf-e2e/runtime-fixtures/smoke.sh toolkit-buf-java-fixture:local
```

The existing [inventory service fixture](../../../examples/protobuf-only/)
provides the Java client and Go server. The
[Java runtime POM](../../../tools/contracts-smoke/runtime/pom.xml) provides the
dependencies for compiling and running the generated Java client.
