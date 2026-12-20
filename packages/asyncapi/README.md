# AsyncAPI for Nx

Register the plugin with `nx add @hao-nx-toolkit/asyncapi`. For an existing installation, run `nx generate @hao-nx-toolkit/asyncapi:init`.

## Initialization and tool diagnostics

`nx add @hao-nx-toolkit/asyncapi` registers the plugin and installs the pinned
workspace-local AsyncAPI Parser, AsyncAPI Bundler, and Spectral CLI. After
installing a local tarball, run `nx generate @hao-nx-toolkit/asyncapi:init`.

Run `nx generate @hao-nx-toolkit/asyncapi:init --models` to add Modelina, or
`nx generate @hao-nx-toolkit/asyncapi:init --governance` to register the
governance project. Use `--skipInstall` to review the manifest changes before
installing dependencies and `--dry-run` to preview the generator changes.

Run `nx generate @hao-nx-toolkit/asyncapi:doctor` to inspect workspace tool
versions, plugin settings, and project configuration. The diagnostic does not
install tools or update workspace files.
