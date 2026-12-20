# Protobuf for Nx

Register the plugin with `nx add @hao-nx-toolkit/protobuf`. For an existing installation, run `nx generate @hao-nx-toolkit/protobuf:init`.

Initialization pins the workspace development dependency `@bufbuild/buf` to `1.76.0`. Run `nx generate @hao-nx-toolkit/protobuf:doctor` to check the installed Buf executable, Git, and tools required by configured generation templates. Java gRPC plugin version verification uses the pinned distribution because it has no version command.

Run `nx generate @hao-nx-toolkit/protobuf:init --governance --dry-run` to preview the deletion governance project. Use `--skipInstall` to update configuration and run the workspace package manager yourself. `--skipFormat` leaves formatting untouched. Local Buf plugins are supported.

With pnpm 11, add `"@bufbuild/buf": false` under `allowBuilds` in `pnpm-workspace.yaml` before installing if the workspace requires a decision for dependency build scripts. Buf's launcher uses its pinned platform package with the postinstall script disabled. Keep existing workspace build policy entries.
