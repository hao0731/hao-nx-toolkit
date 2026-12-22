# Run Protobuf generation with Docker

Keep tool commands and generator options in your Buf v2 template. Use Docker
for an individual plugin or run the whole `buf generate` step in a container.

| Goal                                                   | Setup                                                                                                                             |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Run only the Java gRPC plugin in Docker                | Keep the local runtime. Set the plugin's `local` command to `docker run`. Install `protoc` on the host to generate Java messages. |
| Generate Java messages and gRPC stubs in one container | Set the generated project's runtime to Docker. Use an image with Buf, `protoc`, and `protoc-gen-grpc-java`.                       |

All generation setups need the Nx workspace's Buf installation for the contract bundle.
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

## Mount inputs with a local daemon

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

Mount mode is the default. You can also set `"mode": "mount"` explicitly.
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

## Build with a remote builder

Install Docker Buildx on the Nx worker. Select a builder through your Docker
context or set `BUILDX_BUILDER`. Run `docker buildx inspect --bootstrap` to
confirm the builder can run the selected Linux platform. Make the base image
available to the builder, for example by publishing it to a registry the
builder can access. The Nx worker still installs Buf to produce the contract
bundle. Buildx exports the generated tree to a temporary directory on the
worker for validation and publication.

Set the runtime in the generated project's `protobuf.codegen.json` or in the
Protobuf plugin's `options.runtime` in `nx.json`. Use a Linux base image with
a shell, Buf 1.76.0, and the dependencies of your plugins.

```json
{
  "type": "docker",
  "mode": "build",
  "image": "registry.example.com/codegen/buf:1.76.0",
  "platform": "linux/amd64",
  "files": [
    {
      "source": "dist/codegen/protoc-gen-grpc-java",
      "target": "/opt/tools/protoc-gen-grpc-java"
    }
  ]
}
```

Use the absolute target path in the Buf template. Sources are workspace-relative
ordinary files. The client preserves their executable permissions. Keep tool
downloads and checksum verification in a workspace task. The runner rejects
symlinks, duplicate or overlapping destinations, and destinations in `/input`
or `/work`.

Configure the tool preparation task as an Nx prerequisite for both targets.
This example uses executor-based defaults and retains the inferred bundle
dependency through Nx's array spread. Apply these defaults to build-mode
projects. In a mixed workspace, use scoped target defaults or target names
specific to the corresponding plugin registration.

```json
{
  "targetDefaults": {
    "@hao-nx-toolkit/protobuf:codegen": {
      "dependsOn": [
        "...",
        { "projects": ["protobuf-tools"], "target": "prepare" }
      ]
    },
    "@hao-nx-toolkit/protobuf:check-generated": {
      "dependsOn": [
        "...",
        { "projects": ["protobuf-tools"], "target": "prepare" }
      ]
    }
  }
}
```

### Custom Dockerfile

Set `runtime.dockerfile` to a workspace-relative Dockerfile. The client copies
it as `Dockerfile`; the context also contains `schema.binpb`,
`buf.gen.yaml`, and any declared files under `files/` with their absolute
container paths made relative to that directory. For example,
`/opt/tools/protoc-gen-grpc-java` is staged at
`files/opt/tools/protoc-gen-grpc-java`.

Use the `BASE_IMAGE` build argument for the configured image and `BUF_PATH`
for the executable path, which defaults to `/usr/local/bin/buf`. Keep the
generated paths relative to the Buf output base. The stage named `export`
must contain just that generated tree.

```dockerfile
ARG BASE_IMAGE
FROM ${BASE_IMAGE} AS generate
ARG BUF_PATH
COPY files/ /
COPY schema.binpb buf.gen.yaml /input/
WORKDIR /work
RUN "$BUF_PATH" generate /input/schema.binpb --template /input/buf.gen.yaml --output /work --disable-symlinks
FROM scratch AS export
COPY --from=generate /work/ /
```

Omit `COPY files/ /` when there are no declared files. The bundled Dockerfile
checks the pinned Buf version before generating. Both generation and drift
checking retain `cache: false` in Nx. BuildKit may reuse build layers. Drift
checking compares from staging and leaves the existing generated tree intact.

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

For mount errors, confirm that Docker is running locally. For Buildx errors,
check that the builder is reachable and supports the selected platform. In
both cases confirm the image exists for the requested architecture. Check the image's Buf version and the
paths used in the template. Check Docker Desktop sharing if the daemon rejects
a mount. Doctor reports the configured image and working directory without
starting the image. Buf and Docker report details during generation.

For rollback, restore the saved template and manifest or set
`"runtime": {"type": "local"}` and use host paths in the template. Keep your
generated file ownership manifest with the previous artifacts. Run codegen
with the prior tool versions, run the drift check for committed output, and
rebuild the consumer. Move any unmanaged files outside the generated directory
before regenerating.
