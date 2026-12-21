# Protobuf for Nx

Lint and format proto3 definitions, build a Buf image, and generate Go or Java
gRPC code. Use the image to check for breaking changes before you ship.

## Create your first gRPC contract

Start in the root of an existing Nx workspace running a stable version of Nx
`^23.2.0 || ^24.0.0`. The commands use pnpm. With npm, replace `pnpm nx` with
`npx nx`.

> This plugin is awaiting its first public npm release. The commands below
> require a registry that provides `@hao-nx-toolkit/protobuf`. To try it before
> release, follow the [inventory RPC example](../../examples/protobuf-only/).

With pnpm 11, if your workspace requires a build script decision, add
`"@bufbuild/buf": false` under `allowBuilds` in `pnpm-workspace.yaml` before
installing. Keep the other entries. Buf uses its platform package with the
postinstall script disabled.

```sh
pnpm nx add @hao-nx-toolkit/protobuf
pnpm nx generate @hao-nx-toolkit/protobuf:contract --name=status-api
pnpm nx run status-api:lint
pnpm nx run status-api:format-check
pnpm nx run status-api:bundle
```

Edit `contracts/protobuf/status-api/proto/api/v1/api.proto` to change the
starter `StatusService`. Run `bundle` again to build the binary image at
`dist/contracts/protobuf/status-api/schema.binpb`.

If you already have a Buf module, run only the installation command and
[adopt your contract](#adopt-an-existing-contract).

## Check your installation

`nx add` installs Buf 1.76.0 in your workspace. Run the diagnostic to check Buf,
Git and the tools needed by your generation templates.

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:doctor
```

The diagnostic also checks local imports, lockfiles for registry dependencies
and unmanaged files in generated directories. To preview initialization changes,
run `pnpm nx generate @hao-nx-toolkit/protobuf:init --dry-run`. Use `--skipInstall`
to install dependencies yourself or `--skipFormat` to leave formatting untouched.

## Customize a new contract

The contract generator creates a single-module Buf v2 workspace under `contracts/protobuf/<name>` by default. Use `--directory` and `--tags` to customize the Nx project. The starter proto3 package defaults to `api.v1`. Override it with `--package=corp.status.v1`, and set `--goPackage=example.com/status;statusv1` (quote the value in your shell) or `--javaPackage=com.example.status.v1` to emit language-specific options.

## Adopt an existing contract

Choose one command. Use the first for an existing Nx project or the second
to register a directory as a new Nx project.

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:adopt --project=existing-api
pnpm nx generate @hao-nx-toolkit/protobuf:adopt --name=inventory-api --directory=specs/inventory
```

Adopt accepts a project directory containing `buf.yaml` and one module. It checks the existing sources with the pinned Buf tool in a temporary directory and preserves the original Buf files, proto files, tags, and targets. A config with a dependency list requires a pre-existing `buf.lock`. Buf v1, multiple modules, and non-proto3 local sources require migration before adoption. Use `--dry-run` to preview configuration changes.

## Check and bundle a contract

The `lint` executor applies the contract's Buf lint rules. Run `format-check` to report formatting differences with a failing exit code. Run `format` to write Buf's canonical formatting to the source files.

The `bundle` executor builds a binary Buf image with imports and source locations. Its default output is `dist/contracts/protobuf/<projectName>/schema.binpb`. Set `bundleDirectory` in the plugin options in `nx.json` to choose a workspace-relative directory outside project roots. Each contract writes `<bundleDirectory>/<projectName>/schema.binpb`. If Buf fails to build, the previous image remains available. A contract with dependencies needs an existing `buf.lock`. Update that lockfile explicitly with `buf dep update` from the contract root and review it before retrying.

## Inferred Protobuf tasks

Keep the inferred inputs on cacheable `lint`, `format-check` and `bundle` targets. To add inputs in an authored target or a matching `targetDefaults` entry, use `"inputs": ["...", "{workspaceRoot}/extra.txt"]`. Replacing required inputs or adding exclusion patterns directly to these arrays is rejected. `format`, `breaking` and `check-deletions` run without caching.

An adopted contract with `metadata.protobuf.config: "buf.yaml"` receives
`lint`, `format-check`, `format`, and `bundle` targets. Bundle runs lint
and writes `dist/contracts/protobuf/<project>/schema.binpb`. Only `format`
updates source files.

Set `lintTargetName`, `formatCheckTargetName`, `formatTargetName`,
`bundleTargetName`, or `bundleDirectory` in the plugin's `nx.json` options. Keep the image filename `schema.binpb` so dependent tasks can hash it consistently.
Set `include` or `exclude` on the plugin registration to control which
project configurations Nx passes to the plugin. Keep the inferred image
output and bundle dependency when extending targets. The cached tasks
track the Buf configuration, lockfile, and installed tool contents.

Consumers can import `resolveProtobufContract`, `createBundleDependency`,
and `createBundleInput` from `@hao-nx-toolkit/protobuf/devkit`. Pass the
resolved Nx project graph to discover the active bundle target and its
workspace-relative image path.

## Generate Go gRPC code

Set `go_package` in each proto file before generating code. For the quickstart
with a Go module named `example.com/status`, add this line after `package api.v1;`
in `api.proto`. Replace the module path with the one in your `go.mod`.

```proto
option go_package = "example.com/status/libs/generated/protobuf/status-go/generated/api/v1;statusv1";
```

Make sure your Go binary directory is on `PATH`, then install the generators
and run code generation.

```sh
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
pnpm nx generate @hao-nx-toolkit/protobuf:codegen --contract=status-api --name=status-go --preset=go-grpc
pnpm nx run status-go:codegen
```

The generator creates `protobuf.codegen.json` and `buf.gen.yaml`. Change the project path with `--directory` and its dedicated output subdirectory with `--outputDirectory`. Use `--generatedMode=ephemeral` to ignore the dedicated output directory in Git. Set `codegenTargetName` in the plugin options to rename the inferred target.

The target uses the contract's Buf image and the local plugins listed in the native template. Template `out` values must stay inside the dedicated output and template `inputs` are rejected. The executor checks the selected tools' versions, generates in an isolated directory, and replaces the output only after success. Keep `.protobuf-generated.json` alongside the generated source. Put handwritten files outside the generated directory.

## Generate Java gRPC code

Install protoc 35.1 and protoc-gen-grpc-java 1.81.0 from their pinned
distributions and put both executables on `PATH`. The Java gRPC
generator has no version flag. Run `doctor` to locate it and confirm
its distribution version separately.

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:codegen --contract=status-api --name=status-java --preset=java-grpc
pnpm nx run status-java:codegen
```

Point the Java build at both generated source roots, `generated/messages`
and `generated/grpc`. Set `java_package` in the contract to control the Java
package. Include the Protobuf and gRPC Java runtimes in your build.

## Use a custom local Buf template

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:codegen --contract=status-api --name=status-custom --preset=custom --template=tools/status.buf.gen.yaml
pnpm nx run status-custom:codegen
```

The generator copies the workspace-relative template into the new project's
`buf.gen.yaml`. Edit that copy to change generation. Use Buf v2 and local tools
on `PATH`, with a single command name or an array containing the name followed
by arguments. The supported built-in is `protoc_builtin: java`. The plugin
uses the selected contract image and rejects a template `inputs` override.
Place each `out` under the dedicated output directory. A template's
`clean: true` only applies within the temporary generation directory.

Custom executables run with the same access as the caller. Use trusted tools
and arguments. Nx skips the codegen cache for configurations with an unpinned
executable or local command arguments. Those outputs are recorded with file
digests. If an output has been edited, the task preserves it and asks you to
move it outside the generated output before trying again.

## Connect a consumer build

```sh
pnpm nx generate @hao-nx-toolkit/protobuf:connect --consumer=inventory-service --generated=status-go --targets=build,test
pnpm nx run inventory-service:build
```

Connect adds the generated project and its codegen prerequisite to the selected existing tasks. It adds the generated directory to their cache inputs, including files ignored by Git. To connect both default tasks when scaffolding, pass `--consumer=inventory-service` to `codegen`. The generator preserves existing project configuration and target settings. Set the Go import path or Java source roots in the consumer's build configuration.

## Check committed generated source

```sh
pnpm nx run status-go:check-generated
```

The uncached check regenerates from the inferred bundle in a temporary directory. It reports missing, modified, and extra files without editing the generated directory or Git index. Review the reported differences and run codegen to update committed output. The `checkGeneratedTargetName` plugin option renames the task. Ephemeral projects only infer codegen.

## Compatibility and contract inventory

`breaking` uses the current contract's compiled Buf image. It runs the configured bundle target first and performs an uncached comparison. Choose a Git ref or a saved image. For the JSON report example, set `NX_BASE` to the baseline commit.

```sh
pnpm nx run status-api:breaking --against=origin/main
pnpm nx run status-api:breaking --baselineFile=artifacts/status-v1.binpb
pnpm nx run status-api:breaking --against="$NX_BASE" --format=json --reportFile='dist/reports/{protocol}/{projectName}.json'
```

Git comparison resolves the ref once and compiles tracked historical Protobuf sources under the historical workspace root. Fetch sufficient history before running it. Use a trusted, self-contained `.binpb` image for release comparisons or historical workspaces that depended on remote registry modules. Build the artifact with the corresponding `buf.lock` and retain the historical policy for independent review. Git comparison requires tracked `nx.json`, Protobuf plugin registration, project declarations, and sources. `baselineEntry` can name the registered historical workspace path explicitly.

Enable the independent inventory task with `pnpm nx generate @hao-nx-toolkit/protobuf:init --governance=true`. Set `NX_BASE` to the baseline commit and run the inventory check before affected tasks.

```sh
pnpm nx run protobuf-governance:check-deletions --against="$NX_BASE"
pnpm nx affected -t breaking --against="$NX_BASE"
```

The inventory task detects deleted projects, removed Protobuf metadata and projects outside the plugin's scope. Set `renames` as an old-to-new name map in the governance target's options and in the renamed contract's breaking options. Each explicit rename still compares contract content. `onMissingBaseline=skip-new` requires a readable historical inventory and no unexplained removals. Changes to Buf lint or breaking settings and module include/exclude lists produce `review-required` for Git and inventory checks. The inventory task also flags plugin scan filters and workspace ignore rule changes. Artifact comparison uses the current policy because the image carries descriptors without the historical policy.

Configure default comparison options in the Protobuf plugin's `options.breaking` or the contract's `metadata.protobuf.breaking`. A CLI `baselineFile` replaces a configured Git source. Supply just one source at each configuration level. The report includes Buf rules and source locations, the baseline commit or artifact identity, and the current revision. Use `--format=json` for a JSON report on stdout and in any requested `reportFile`.
