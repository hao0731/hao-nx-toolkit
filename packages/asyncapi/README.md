# AsyncAPI for Nx

The plugin supports stable Nx versions in the peer range `^23.2.0 || ^24.0.0`. To try the current source build, install a locally packed archive in an existing Nx workspace and initialize it.

```sh
npm install --save-dev /absolute/path/to/asyncapi.tgz
npm exec -- nx generate @hao-nx-toolkit/asyncapi:init
```

Use the workspace package manager for installation and Nx commands. Registry-based installation uses `nx add @hao-nx-toolkit/asyncapi` after publication.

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

If you add cache inputs to an inferred AsyncAPI target, retain its inputs with
the Nx spread entry. For example, set
`"inputs": ["...", "{projectRoot}/generation-settings.json"]`.
Additional positive file paths, environment inputs and runtime inputs are
supported. Keep these settings additive so changes to contracts, tool versions
and generated prerequisites invalidate the correct tasks.

The plugin registration accepts `validateTargetName`, `lintTargetName`,
`bundleTargetName`, and `bundleDirectory`. For example, set
`"bundleTargetName": "event-bundle"` when another plugin owns `bundle`.
The inferred task sequence follows the configured names. To move bundles,
set `bundleDirectory` to a workspace-relative directory such as
`dist/event contracts`. Keep the inferred single-file output declaration and
task dependencies. Nx hashes the input documents, ruleset, project
configuration, dependency lockfile, and workspace tool identities. Local
YAML/JSON Spectral extensions also participate in inference and the lint hash.
Lint runs without caching when Spectral dependencies cannot be enumerated, such
as rulesets that load custom JavaScript functions or module-based extensions. Git
compatibility and deletion checks request review if a local ruleset extension
changes or its dependencies cannot be compared. Historical local extensions
must be tracked in Git.

Consumers can import `resolveAsyncApiContract`, `createBundleDependency`, and
`createBundleInput` from `@hao-nx-toolkit/asyncapi/devkit`. They describe the
resolved contract and use its bundle target and output for task configuration.

## Generate Go and Java models

The models generator adds pinned Modelina to the workspace on demand. Each model project
declares its input contract and owns its output directory.

```sh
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

## Compatibility and contract inventory

Run the contract's inferred `breaking` target against an immutable Git commit in CI.
For release checks, compare against a trusted, self-contained AsyncAPI 3.0.0 bundle.
The default Git ref is `origin/main`. The comparison resolves the ref again on every
run and reconstructs the historical contract together with its tracked references.
Fetch the baseline and sufficient history if a shallow checkout cannot resolve it.

```sh
pnpm nx run order-events:breaking --against="$NX_BASE"
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --format=json --reportFile=reports/{projectName}.json
pnpm nx generate @hao-nx-toolkit/asyncapi:init --governance
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE"
```

Run the governance target independently of `nx affected` so removed projects are
still checked. Governance checks both inventories and compares the contents of
explicitly renamed contracts. For a rename, set `renames` in the AsyncAPI plugin's
`options.breaking` in `nx.json`, mapping the historical name to the current name.
Keep that mapping one-to-one. If the project name is unchanged, the comparison
reads the entry declared in the historical project automatically. Use
`--baselineEntry=contracts/archive/orders.yaml` to select an explicit entry inside
the Git snapshot.

Workspace defaults belong in the plugin's `options.breaking`. Per-project defaults
belong in `metadata.asyncapiBreaking`. The command line takes precedence and a
baseline selection at a higher level replaces the lower-level selection. Use only
one of `against` and `baselineFile` at any one level. The default
`onMissingBaseline=fail` detects an absent baseline. Use `skip-new` only with the
Git inventory, where a valid baseline can prove a contract is new and explain
all removed names. A change to scan scope, ignore rules or rule definitions can
require review.

The comparison checks stable channel addresses, operation direction, message
names, JSON types, direction-sensitive required fields and enum changes. It
allows additions such as an independent channel or a new optional field in a
supported open object. Local reference aliases are resolved before comparison.
Complex schemas, unknown formats, bindings, ambiguous renames and other
unsupported material changes require manual review. It cannot establish
compatibility for a consumer with stricter deserialization rules than the contract.

The task exits nonzero for `breaking`, `review-required`, or `error`. A mixed
report retains both breaking and review findings. Console output supports text and
JSON. Saved reports use JSON and isolate files by protocol and project.

### Connect a consumer and check generated files

```sh
nx generate @hao-nx-toolkit/asyncapi:connect --consumer=orders --generated=order-go --targets=build,test
nx run orders:build
nx run order-go:check-generated
```

The consumer must already have the selected targets. The generator preserves
their commands and adds an explicit dependency on the configured code generation
target and a hash input for its outputs. The default targets are `build,test`.
You can also specify `--consumer=orders` when creating a models or template
project for a consumer that already has both targets. Set the language's import
paths and dependencies in the consumer separately.

Use `check-generated` for committed sources. It rerenders from the contract
bundle, compares file contents, and reports missing, modified and unexpected
files without writing to the generated directory. Review the differences,
move unmanaged files outside the output directory, then run the printed
codegen command and commit the regenerated files. Use
`checkGeneratedTargetName` to rename this task. Projects with
`generatedMode: ephemeral` omit the drift task.

The [standalone AsyncAPI example](../../examples/asyncapi-only/) runs a Go
consumer from a local package archive.
