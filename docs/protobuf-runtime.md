# Run Protobuf generation with Docker

Keep tool commands and generator options in your Buf v2 template. Use Docker
for an individual plugin or run the whole `buf generate` step in a container.

| Goal                                                   | Setup                                                                                                                             |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Run only the Java gRPC plugin in Docker                | Keep the local runtime. Set the plugin's `local` command to `docker run`. Install `protoc` on the host to generate Java messages. |
| Generate Java messages and gRPC stubs in one container | Set the generated project's runtime to Docker. Use an image with Buf, `protoc`, and `protoc-gen-grpc-java`.                       |

Both modes need the Nx workspace's Buf installation for the contract bundle.
Install the JDK and Java dependencies wherever you compile or run the generated
sources. The container mode covers generation and drift checks.

## Run one plugin in Docker

Prepare a trusted local image whose entrypoint runs `protoc-gen-grpc-java`.
Keep the default local runtime and use a custom `buf.gen.yaml`.

```yaml
version: v2
plugins:
  - protoc_builtin: java
    protoc_path: /opt/protobuf/bin/protoc
    out: generated/messages
  - local:
      [
        docker,
        run,
        --rm,
        -i,
        --pull=never,
        --network=none,
        registry.example.com/codegen/grpc-java:1.81.0,
      ]
    out: generated/grpc
```

Use your installed `protoc` path and the name of your prepared image. Prefer an
immutable image digest in CI. Buf sends the binary plugin request on standard
input and reads the response from standard output. Keep `-i`, omit TTY options
and send plugin logs to standard error. Buf writes the response to the staged
output directory. If you interrupt an external Docker command, check whether
its container is still running and stop that specific container if needed.

## Run the full generation step in Docker

Prepare a local Linux image for amd64 or arm64 with Buf 1.76.0 and the tools
referenced by your template. Set the runtime in `protobuf.codegen.json`.

```json
{
  "contract": "inventory-rpc",
  "config": "buf.gen.yaml",
  "outputDirectory": "generated",
  "generatedMode": "committed",
  "runtime": {
    "type": "docker",
    "image": "registry.example.com/codegen/java-toolchain:1.0.0",
    "platform": "linux/amd64",
    "bufPath": "/usr/local/bin/buf"
  }
}
```

Choose the actual image reference and platform. The CLI uses an image already
available on the daemon. The generation log reports the immutable image ID
and platform. The default platform is the host architecture and
the default executable is `/usr/local/bin/buf`. A workspace can also set
`options.runtime` in the Protobuf registration in `nx.json`. When a project
sets its own runtime, that entire object takes precedence.

Set the template's commands and paths for the container environment.

```yaml
version: v2
plugins:
  - protoc_builtin: java
    protoc_path: /usr/local/bin/protoc
    out: generated/messages
  - local: /usr/local/bin/protoc-gen-grpc-java
    out: generated/grpc
```

Docker runs Buf from `/work` with an isolated output directory and read-only
bundle and template mounts. Include your tools and scripts in the image.
Use a local daemon with access to the bind-mount paths. Docker Desktop must
share those paths. The runtime disables networking and supports self-contained
images. Remove a custom `workingDirectory` before switching to Docker.
Use a local runtime for commands that need the host workspace or launch Docker.

## Verify and migrate a generated project

Start with one generated project. Preserve a known-good version of its manifest,
template, and generated sources. Apply the new template and runtime, then run
diagnostics, generation, and the drift check.

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:doctor
pnpm nx run inventory-java:codegen
pnpm nx run inventory-java:check-generated
```

Substitute your generated project name. Committed projects expose the drift
check. Review the Java sources in `generated/messages` and `generated/grpc`
and build the consumer with both roots. Docker generation and templates with
custom Docker commands run without codegen caching.

If generation fails, confirm that Docker is running locally and the image
exists for the requested architecture. Check the image's Buf version and the
paths used in the template. Check Docker Desktop sharing if the daemon rejects
a mount. Doctor reports the configured image and working directory without
starting the image. Buf and Docker report details during generation.

For rollback, restore the saved template and manifest or set
`"runtime": {"type": "local"}` and use host paths in the template. Keep your
generated file ownership manifest with the previous artifacts. Run codegen
with the prior tool versions, run the drift check for committed output, and
rebuild the consumer. Move any unmanaged files outside the generated directory
before regenerating.
