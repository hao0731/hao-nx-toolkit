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

Nx infers these targets for projects with `metadata.asyncapi.entry` in
`project.json` or `package.json#nx`. Keep the metadata in one file. Local
references add dependencies on the projects that own the referenced files, so
a shared schema change affects its consumers. Keep these inputs visible to Nx.

The plugin registration accepts `validateTargetName`, `lintTargetName`,
`bundleTargetName`, and `bundleDirectory`. For example, set
`"bundleTargetName": "event-bundle"` when another plugin owns `bundle`.
The inferred task sequence follows the configured names. To move bundles,
set `bundleDirectory` to a workspace-relative directory such as
`dist/event contracts`. Keep the inferred single-file output declaration and
task dependencies. Nx hashes the input documents, ruleset, project
configuration, dependency lockfile, and workspace tool identities.

Consumers can import `resolveAsyncApiContract`, `createBundleDependency`, and
`createBundleInput` from `@hao-nx-toolkit/asyncapi/devkit`. They describe the
resolved contract and use its bundle target and output for task configuration.

## Generate Go and Java models

Install the pinned workspace Modelina dependency once. Each model project
declares its input contract and owns its output directory.

```sh
nx generate @hao-nx-toolkit/asyncapi:init --models
nx generate @hao-nx-toolkit/asyncapi:models --contract=order-events --name=order-go --language=go --package=events
nx generate @hao-nx-toolkit/asyncapi:models --contract=order-events --name=order-java --language=java --package=shop.events
nx run order-go:codegen
nx run order-java:codegen
```

The generator writes `asyncapi.codegen.json` and defaults to
`libs/generated/asyncapi/<name>/generated`. Set `--generatedMode=ephemeral`
to ignore the output directory. Nx runs the declared contract's bundle target
first. Use `codegenTargetName` in the plugin configuration to rename generation.

Go models use `encoding/json` field names from the schema. Java models use
Jackson annotations. The generated sources and their language dependencies
must be added to your consumer's Go module or Java source set. Model generation
accepts JSON object payloads with local references. Cyclic references, unsupported
schema formats, and conflicting payload names produce errors. The Go preset
serializes declared properties and omits arbitrary extra fields.

Keep handwritten files outside the dedicated output. The executor rewrites
generated sources as a directory and checks ownership before loading cached
outputs. Run the optional installed-package interop test with Go 1.26.2, JDK 21,
and Maven using `TOOLKIT_E2E_MODEL_INTEROP=1 pnpm nx run asyncapi-e2e:e2e`.

### Local code generation templates

Create a template project from a trusted directory in the workspace.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:template --name=order-ports \
  --contract=order-events --template=tools/templates/go-ports \
  --modelProject=order-events-go \
  --parameters='{"package":"orderports","role":"publisher","modelImport":"example.com/shop/libs/generated/asyncapi/order-events-go/generated"}'
pnpm nx run order-ports:codegen
```

The directory must contain `template.cjs` and `parameters.schema.json`.
The CommonJS module exports a synchronous or async function that receives the
parsed bundle and the parameters object. Return an object mapping relative
`.go` or `.java` paths to source text. The template executes as trusted
workspace code. Keep rendering deterministic and read only the supplied
bundle, template directory, and declared package dependencies.

The parameter schema defines an object with `additionalProperties: false`
and string properties. It supports `required`, string `enum`, and `pattern`.
Declare any npm dependencies in the template's own `package.json` with exact
versions and install them in the workspace before generation. Nx tracks the
template directory, declared dependencies, and workspace lockfile. Execution
requires a local directory and uses the packages already installed there or
in its parent workspace.

Set `--modelProject` when the generated interfaces import Go models from the
same contract. This adds a project dependency. The template receives the bundle,
so rendering does not need to execute model generation first. Consumers should
build with both generated projects available. The [Go ports template](../../examples/asyncapi-only/templates/go-ports/)
uses `send` for the Publisher and `receive` for the Handler.
