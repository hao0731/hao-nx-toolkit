# Protobuf for Nx

Register the plugin with `nx add @hao-nx-toolkit/protobuf`. For an existing installation, run `nx generate @hao-nx-toolkit/protobuf:init`.

Initialization pins the workspace development dependency `@bufbuild/buf` to `1.76.0`. Run `nx generate @hao-nx-toolkit/protobuf:doctor` to check the installed Buf executable, Git, and tools required by configured generation templates. Java gRPC plugin version verification uses the pinned distribution because it has no version command.

Run `nx generate @hao-nx-toolkit/protobuf:init --governance --dry-run` to preview the deletion governance project. Use `--skipInstall` to update configuration and run the workspace package manager yourself. `--skipFormat` leaves formatting untouched. Local Buf plugins are supported.

With pnpm 11, add `"@bufbuild/buf": false` under `allowBuilds` in `pnpm-workspace.yaml` before installing if the workspace requires a decision for dependency build scripts. Buf's launcher uses its pinned platform package with the postinstall script disabled. Keep existing workspace build policy entries.

## Create or adopt a contract

```sh
nx generate @hao-nx-toolkit/protobuf:contract --name=status-api
nx generate @hao-nx-toolkit/protobuf:adopt --project=existing-api
nx generate @hao-nx-toolkit/protobuf:adopt --name=status-api --directory=specs/status
```

The contract generator creates a single-module Buf v2 workspace under `contracts/protobuf/<name>` by default. Use `--directory` and `--tags` to customize the Nx project. The starter proto3 package defaults to `api.v1`. Override it with `--package=corp.status.v1`, and set `--goPackage=example.com/status;statusv1` (quote the value in your shell) or `--javaPackage=com.example.status.v1` to emit language-specific options.

Adopt accepts a project directory containing `buf.yaml` and one module. It checks the existing sources with the pinned Buf tool in a temporary directory and preserves the original Buf files, proto files, tags, and targets. A config with a dependency list requires a pre-existing `buf.lock`. Buf v1, multiple modules, and non-proto3 local sources require migration before adoption. Use `--dry-run` to preview configuration changes.

## Check and bundle a contract

The `lint` executor applies the contract's Buf lint rules. Run `format-check` to report formatting differences with a failing exit code. Run `format` to write Buf's canonical formatting to the source files.

The `bundle` executor builds a binary Buf image with imports and source locations. Its default output is `dist/contracts/protobuf/<projectName>/schema.binpb`. Set `outputPath` in the target's options to use another workspace-relative `.binpb` file outside project roots. If Buf fails to build, the previous image remains available. A contract with dependencies needs an existing `buf.lock`. Update that lockfile explicitly with `buf dep update` from the contract root and review it before retrying.

## Inferred Protobuf tasks

An adopted contract with `metadata.protobuf.config: "buf.yaml"` receives
`lint`, `format-check`, `format`, and `bundle` targets. Bundle runs lint
and writes `dist/contracts/protobuf/<project>/schema.binpb`. Only `format`
updates source files.

Set `lintTargetName`, `formatCheckTargetName`, `formatTargetName`,
`bundleTargetName`, or `bundleDirectory` in the plugin's `nx.json` options.
Set `include` or `exclude` on the plugin registration to control which
project configurations Nx passes to the plugin. Keep the inferred image
output and bundle dependency when extending targets. The cached tasks
track the Buf configuration, lockfile, and installed tool contents.

Consumers can import `resolveProtobufContract`, `createBundleDependency`,
and `createBundleInput` from `@hao-nx-toolkit/protobuf/devkit`. Pass the
resolved Nx project graph to discover the active bundle target and its
workspace-relative image path.

## Generate Go gRPC code

Install the pinned Go generators and add their Go binary directory to `PATH`.

```sh
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
nx generate @hao-nx-toolkit/protobuf:codegen --contract=status-api --name=status-go --preset=go-grpc
nx run status-go:codegen
```

Set `go_package` in each source proto to its actual Go import path. For a root module named `example.com/status`, a proto at `corp/status/v1/api.proto` uses `example.com/status/libs/generated/protobuf/status-go/generated/corp/status/v1;statusv1` with the default generated project location.

The generator creates `protobuf.codegen.json` and `buf.gen.yaml`. Change the project path with `--directory` and its dedicated output subdirectory with `--outputDirectory`. Use `--generatedMode=ephemeral` to ignore the dedicated output directory in Git. Set `codegenTargetName` in the plugin options to rename the inferred target.

The target uses the contract's Buf image and the local plugins listed in the native template. Template `out` values must stay inside the dedicated output and template `inputs` are rejected. The executor checks the selected tools' versions, generates in an isolated directory, and replaces the output only after success. Keep `.protobuf-generated.json` alongside the generated source. Put handwritten files outside the generated directory.
