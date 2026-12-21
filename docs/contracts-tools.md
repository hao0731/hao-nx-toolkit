# Contract tool compatibility smoke test

The smoke test exercises the AsyncAPI and Protobuf tools in an isolated temporary directory. It uses bundled AsyncAPI 3.0.0 and a two-file proto3 Buf module. It compiles the generated Go and Java source and calls a loopback Go gRPC server from both languages.

## Versions exercised on macOS arm64

| Tool                              | Version                 | Source and installation                                                       | Verification                                                        |
| --------------------------------- | ----------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Node and npm                      | 24.14.1 and 11.11.0     | Node distribution on `PATH`                                                   | `node --version`, `npm --version`                                   |
| AsyncAPI Parser                   | 3.6.6                   | `@asyncapi/parser` in the smoke npm lock                                      | `npm ls @asyncapi/parser` in the temp install                       |
| AsyncAPI Bundler                  | 1.1.1                   | `@asyncapi/bundler` in the smoke npm lock                                     | `npm ls @asyncapi/bundler` in the temp install                      |
| Modelina                          | 5.10.1                  | `@asyncapi/modelina` in the smoke npm lock                                    | `npm ls @asyncapi/modelina` in the temp install                     |
| Spectral CLI                      | 6.17.1                  | `@stoplight/spectral-cli` in the smoke npm lock                               | `spectral --version`                                                |
| Buf                               | 1.76.0                  | `@bufbuild/buf` and platform binary in the smoke npm lock                     | `buf --version`                                                     |
| Go                                | 1.26.2                  | Go distribution on `PATH`                                                     | `go version`                                                        |
| Go Protobuf generator and runtime | 1.36.11                 | Go module proxy, generator in `GOBIN`, runtime in `go.mod`                    | `protoc-gen-go --version`, `go list -m google.golang.org/protobuf`  |
| Go gRPC generator and runtime     | 1.6.1 and 1.81.0        | Go module proxy, generator in `GOBIN`, runtime in `go.mod`                    | `protoc-gen-go-grpc --version`, `go list -m google.golang.org/grpc` |
| protoc and Java Protobuf runtime  | 35.1 and 4.35.1         | Maven Central `com.google.protobuf`, compiler on `PATH`, runtime in `pom.xml` | `protoc --version`, Maven classpath                                 |
| Java gRPC generator and runtime   | 1.81.0                  | Maven Central `io.grpc`, generator on `PATH`, runtime in `pom.xml`            | Check the generator artifact checksum and the Maven classpath       |
| Java                              | Eclipse Temurin 21.0.13 | JDK on `PATH`                                                                 | `java --version` and `javac --version`                              |
| Maven and dependency plugin       | 3.10.0 and 3.11.0       | Maven distribution on `PATH` and plugin from Maven Central                    | `mvn --version` and test log                                        |
| Jackson Databind                  | 2.22.0                  | Maven Central `com.fasterxml.jackson.core` in `pom.xml`                       | Maven classpath                                                     |

The npm lock includes package integrity values and the Go fixture records dependency checksums in `go.sum`. The Maven POM pins the top-level dependencies. The smoke uses system Maven and is separate from the packaged-plugin and CI acceptance suites.

## Run the smoke test

With Node 24, Go 1.26.2, JDK 21, and Maven on `PATH`, install the native plugins into a dedicated directory. These commands use the macOS arm64 artifacts. Other platforms need their corresponding native Maven classifiers and checksums.

```sh
tool_bin="$(mktemp -d)"
GOBIN="$tool_bin" go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
GOBIN="$tool_bin" go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
curl -fsSL -o "$tool_bin/protoc" \
  https://repo.maven.apache.org/maven2/com/google/protobuf/protoc/4.35.1/protoc-4.35.1-osx-aarch_64.exe
curl -fsSL -o "$tool_bin/protoc-gen-grpc-java" \
  https://repo.maven.apache.org/maven2/io/grpc/protoc-gen-grpc-java/1.81.0/protoc-gen-grpc-java-1.81.0-osx-aarch_64.exe
(
  cd "$tool_bin"
  printf '%s\n' \
    'd81c6d9240f7eb8d18d41c6abc9cd6ca7896e370c7b575adfcf2fa1d600727de  protoc' \
    '737e7d52f11af89f39295e8a14e5ccb94582626c81e559137e62df8fc27cd6a4  protoc-gen-grpc-java' \
    | shasum -a 256 -c -
)
chmod +x "$tool_bin/protoc" "$tool_bin/protoc-gen-grpc-java"
PATH="$tool_bin:$PATH" tools/contracts-smoke/smoke.sh
```

The script fetches locked npm and Go dependencies plus the pinned Maven dependencies. Maven may consult its regular local cache. The script frees its temporary directory on exit. The directory created by the setup commands remains available to rerun the test.

## Observed results and limitations

| Check                       | Observed result                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AsyncAPI Parser and Bundler | The parser rejects an unsupported operation action and resolves the local JSON payload in the valid YAML contract. The bundled document passes a second parse without the external reference.                                               |
| Spectral                    | The bundled document exits 0. Changing the title exits 1 with the `orders-title` diagnostic at `info.title`.                                                                                                                                |
| Modelina defaults           | `SMOKE_DEFAULT_GO=true` reproduces the JSON interoperability failure. Go emits PascalCase keys and a present, empty optional note.                                                                                                          |
| Modelina with JSON presets  | The Go preset preserves JSON keys and uses `omitempty` for the optional field. The Java Jackson preset emits `JsonProperty` annotations. The real Go → Java → Go test passes with nested items and both a Unicode note and an omitted note. |
| Buf                         | Native lint and the read-only format check exit 0. One binary image retains the imported message for Go and Java generation. The identical image comparison exits 0. Deleting the RPC yields Buf exit 100 and the removed-RPC diagnostic.   |
| gRPC                        | Go and Java compile against generated stubs. Both clients call the same Go server on an ephemeral loopback port and read the expected remaining quantity of 3.                                                                              |
| Full smoke script           | Exit 0 on macOS arm64 with the versions above.                                                                                                                                                                                              |

The Go JSON preset is a focused demonstration for this fixture. It excludes Modelina's additional-properties map from serialization and cannot distinguish a present empty string from an absent optional string. A production generator needs a defined policy for unknown fields, presence, key escaping, and schema features beyond this fixture. The bundled document confirms ordinary local references. It leaves cycles, remote references, and other payload formats outside this smoke's coverage. The Buf fixture checks a local import and an RPC removal, with external dependencies and custom options still to be verified. Linux and Windows remain unverified by this run.

For Linux x86_64, the [CI installer](../tools/contracts-smoke/install-linux-tools.sh) verifies the downloaded protoc, Java gRPC plugin, and Maven bytes before adding their directories to the job path. The [checkout example](../examples/ecommerce-checkout/) pins Maven through its wrapper and verifies the resolved Java runtime JARs. Its installed-package tests also cover the production Go model preset, which distinguishes an omitted optional note from a present empty note.
