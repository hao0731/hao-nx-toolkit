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
