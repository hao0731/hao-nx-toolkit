# Protobuf for Nx

Lint and format proto3 definitions, build a Buf image, and generate Go or Java
gRPC code. Use the image to check for breaking changes before you ship.

## Create your first gRPC contract

Start in the root of an existing Nx workspace running a stable version of Nx
`^23.2.0 || ^24.0.0`. The commands use pnpm. With npm, replace `pnpm nx` with
`npx nx`.

For a complete walkthrough, see the [inventory RPC example](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/protobuf-only/).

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

## Nx project tags

To assign Nx tags, pass `--tags=team:shipping,scope:orders` when you create a project
with `contract`, `adopt`, `codegen`, or `init --governance`. Omit `--tags` to leave the field unset.
Adopting an existing project preserves its tags.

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

For disjoint Protobuf registrations, each registration's `onGraphError` policy
applies to its projects during discovery and dependency inference. Output
checks still consider project roots and declared outputs across registrations.
In report mode, Protobuf also reports overlapping output directories for
Protobuf and OpenAPI Go or AsyncAPI generation targets on the same project.
Set a separate `outputDirectory` in the Protobuf manifest and update the Buf
template to match before running either generation target.
See [contract graph diagnostics](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/contract-diagnostics.md) for the
workspace check and report format.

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
`buf.gen.yaml`. Edit that copy to choose your tools and generation options.
Use Buf v2 with an executable name, an executable path, or an array with the
executable followed by arguments. Java message generation also accepts a
`protoc_path` string or array on a `protoc_builtin: java` entry. For example,
`protoc_path: [./tools/protoc, --fatal_warnings]` enables fatal warnings when
using the specified executable. The supported arguments are `--fatal_warnings`,
`--experimental_editions`, and `--experimental_allow_proto3_optional`. Flags
such as `--descriptor_set_out` and argument files can write outside Buf's staged
output and are rejected.

### Use tools managed by your project

For example, to use a dedicated Go module, declare the tools in its `go.mod`
with Go 1.24 or later and use this template.

```yaml
version: v2
plugins:
  - local: [go, tool, protoc-gen-go]
    out: generated
    opt: [paths=source_relative]
  - local: [go, tool, protoc-gen-go-grpc]
    out: generated
    opt: [paths=source_relative]
```

Use `--workingDirectory=tools/protobuf` when scaffolding this custom template,
or set `workingDirectory` in the generated project's `protobuf.codegen.json`.
The directory must exist and is relative to the Nx workspace root. Set it
explicitly for templates with relative executable paths. Go selects tool
versions through the selected module and effective `go.work`. The Node package
manager selects the installed package version from the configured project.
Codegen fails if the template's command or required dependencies are unavailable. File paths inside `buf.gen.yaml`
follow Buf's working directory rules. The manifest's `config` and
`outputDirectory` remain relative to the generated project.

```json
{
  "contract": "status-api",
  "config": "buf.gen.yaml",
  "outputDirectory": "generated",
  "generatedMode": "committed",
  "workingDirectory": "tools/protobuf",
  "additionalInputs": [
    "{workspaceRoot}/tools/protobuf/go.mod",
    "{workspaceRoot}/tools/protobuf/go.sum"
  ]
}
```

For TypeScript, install `@bufbuild/protoc-gen-es` in the Node project and point
`workingDirectory` there. Use `local: [pnpm, --silent, exec, protoc-gen-es]`
with `opt: [target=ts]` in a pnpm project. With npm, use
`local: [npm, exec, --, protoc-gen-es]` after installing the dependency.
For a cross-platform command, you can pass `node` and the plugin's JavaScript
bin entry as separate array elements. Use `nx generate @hao-nx-toolkit/protobuf:doctor`
to inspect the generation settings. Run the command from the configured
directory when troubleshooting tool discovery.

### Output and caching

The task passes the selected contract image to Buf. Keep each `out` inside
`outputDirectory`. The template cannot override `inputs` or use `remote`
plugins. Buf writes into a temporary output base, so `clean: true` applies to
that base. Custom commands run with the caller's permissions and must use
stdout only for the Protobuf plugin response.

Use `additionalInputs` for tool manifests, lockfiles, workspace files, and
scripts you want Nx to track. These entries supplement the required inputs.
Custom commands and explicit working directories run without codegen caching.
Keep `.protobuf-generated.json` with the generated source and move hand-written
files outside the output directory. If you need to compare the result with
direct Buf generation, use the same template and working directory, pass the
contract image, and select a separate output base with `--output`.

See [TypeScript generation with Node](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/protobuf-node.md) for a Windows and POSIX example.
See [Docker code generation](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/protobuf-runtime.md) for the container
workflow. Docker uses local bind mounts by default. Set `runtime.mode` to
`build` to use Buildx with a remote builder and a client-side exporter.
Generation and drift checks run uncached in this mode.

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
pnpm nx affected -t breaking --against="$NX_BASE" --format=json --reportFile='dist/reports/{protocol}/{projectName}.json'
```

The inventory task detects deleted projects, removed Protobuf metadata and projects outside the plugin's scope. For example, if you rename `status-v1` to `status-api`, set `"renames": { "status-v1": "status-api" }` in **both** of these places while the baseline still uses the old name.

- In the governance project, set `targets.check-deletions.options.renames` so the inventory task can match the projects.
- In the current contract, set `metadata.protobuf.breaking.renames` so `breaking` can find its baseline.

Each explicit rename compares contract content using the selected policy source. The inventory report lists the effective policy for every renamed project and identifies the project on the resulting findings. Inventory and Buf configuration review findings remain blocking. `onMissingBaseline=skip-new` requires a readable historical inventory and no unexplained removals. Changes to Buf lint or breaking settings and module include/exclude lists produce `review-required` for Git and inventory checks. The inventory task also flags plugin scan filters and workspace ignore rule changes. Artifact comparison requires `policy.source=current` because the image carries descriptors without the historical policy.

### Choose Buf rules and the task outcome

Buf applies the breaking rules and exclusions in the contract's existing `buf.yaml`. With `FILE`, marking a proto3 field deprecated preserves compatibility. Removing the field breaks compatibility even with its name and number reserved. With `WIRE_JSON` already configured in both revisions, reserving both allows that removal. A rule excluded by Buf produces no finding.

Compatibility checks enforce Buf's findings by default. To let one internal contract succeed with a warning when Buf detects a breaking change, add the following to its project metadata.

```json
{
  "metadata": {
    "protobuf": {
      "config": "buf.yaml",
      "breaking": {
        "policy": { "mode": "warn" }
      }
    }
  }
}
```

Set workspace defaults under the Protobuf plugin's `options.breaking` in `nx.json` and project settings under `metadata.protobuf.breaking`. The CLI's `--policy.source=current|baseline` takes precedence over project metadata and then plugin options. The default is `current`. In current mode, `--policy.mode=warn` or `--policy.mode=enforce` takes precedence over project and workspace mode. A CLI `baselineFile` replaces a configured Git comparison. Supply one comparison source at each configuration level.

### Pin the policy to the Git baseline in CI

Configure the protected CI job to set `NX_BASE` to a trusted commit and pass both `--against` and `--policy.source=baseline`. Run the independent inventory task before the affected tasks.

```sh
pnpm nx run protobuf-governance:check-deletions --against="$NX_BASE" --policy.source=baseline
pnpm nx affected -t breaking --against="$NX_BASE" --policy.source=baseline --format=json --reportFile='dist/reports/{protocol}/{projectName}.json'
```

Nx determines which projects are affected separately from the plugin's `--against` comparison. In baseline mode, policy comes from the tracked historical contract declaration in `project.json` or `package.json` (under `nx.metadata`), then the historical Protobuf registration that scans that project, then the `enforce` default. An explicit rename uses the original project's policy. The pinned commit supplies the inventory, policy, and historical Protobuf sources. Only the current invocation settings select the policy source. A verified new project receives `enforce`. Set `onMissingBaseline=skip-new` to let a verified new project pass without a comparison. Baseline mode rejects `baselineFile` and explicit invocation overrides of `policy.mode`.

This protection covers only `policy.mode`. Protect the CI job, Nx task selection, Buf binaries and rules, and any trusted artifacts separately. Invalid configuration, unavailable baselines or tools, failed comparisons, report write failures, and inventory or Buf configuration review findings still fail the task in warn mode.

Use `--format=json` for structured output on stdout and in any requested `reportFile`. The report retains Buf rules, locations, and `toolVersions` and adds a common `engine`, effective `policy`, per-finding `classification` and `action`, and final `decision` and `success`. It includes the baseline commit or artifact identity and the current revision. If you previously inferred task success from `status`, use `success` or `decision` instead. A native break in warn mode has `status: "breaking"`, `decision: "warn"`, and `success: true`. Text and JSON both show the selected policy source. Baseline reports identify the resolved commit, historical project name when available, and whether the mode came from the project, workspace, or defaults. A verified new project is reported with the `new-project` reason. Rename inventory reports use `projectPolicies` to identify the policy for each renamed contract. Keep the literal `{protocol}` and `{projectName}` placeholders in shared CI commands. The plugin expands them for each contract.
