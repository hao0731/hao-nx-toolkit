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

## Contract generators

Create a new AsyncAPI 3.0.0 project with a local Spectral ruleset.

```sh
nx generate @hao-nx-toolkit/asyncapi:contract --name=shipping-events --layout=modular --format=json
```

The default directory is `contracts/asyncapi/<name>`. The generator defaults
to YAML and a single file. Choose `--layout=modular` to place the payload
schema in a separate file. Pass `--tags` as a comma-separated list to select
the project's classification. Projects default to `scope:shared` and
`role:production`.

Adopt an existing project by name or use `--name` and `--directory` for a
standalone contract. Both entry and optional ruleset paths are relative to
the project.

```sh
nx generate @hao-nx-toolkit/asyncapi:adopt --project=shipping-events --entry=events.yaml --ruleset=.spectral.yaml
```

Initialize and install workspace tools before adoption. Adoption validates
the entry and its workspace-local YAML and JSON references before writing
project metadata. It preserves the existing project configuration location.
Use `--dry-run` to preview changes. For example, `--entry=../events.yaml`
is rejected because the entry must be inside its project.

## Validate, lint, and bundle

- `validate` runs the workspace AsyncAPI Parser against the entry and its
  local YAML and JSON references. Diagnostics include the document path.
- `lint` applies the project's explicit Spectral ruleset. When there is no
  configured ruleset, the default checks for a nonempty contract title.
  Spectral errors fail the task.
- `bundle` writes one self-contained YAML file at
  `dist/contracts/asyncapi/<project>/asyncapi.yaml`. It parses the result
  again before replacing any previous bundle.

The entry and optional ruleset are relative to the contract project. Document
references may cross project directories within the workspace. Use relative
YAML or JSON references. The executors reject remote references, symlink paths,
and references outside the workspace.
