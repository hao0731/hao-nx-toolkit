# AsyncAPI for Nx

Validate, lint and bundle AsyncAPI 3.0.0 event contracts. Check changes
against a Git commit or a saved bundle, and generate Go or Java models
for your services.

## Create your first event contract

Start in the root of an existing Nx workspace running a stable version of Nx
`^23.2.0 || ^24.0.0`. The commands use pnpm. With npm, replace `pnpm nx` with
`npx nx`.

For a complete walkthrough, see the [Go consumer example](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/asyncapi-only/).

```sh
pnpm nx add @hao-nx-toolkit/asyncapi
pnpm nx generate @hao-nx-toolkit/asyncapi:contract --name=order-events
pnpm nx run order-events:validate
pnpm nx run order-events:lint
pnpm nx run order-events:bundle
```

Edit `contracts/asyncapi/order-events/asyncapi.yaml` to describe your events.
Run `bundle` again to produce `dist/contracts/asyncapi/order-events/asyncapi.yaml`.
Share that file with consumers who need the complete contract.

If you already have an AsyncAPI document, run only the installation command
and [adopt your contract](#adopt-an-existing-contract).

## Check your installation

`nx add` registers the plugin and installs AsyncAPI Parser, AsyncAPI Bundler,
`@asyncapi/diff` and Spectral CLI in your workspace. To check tool versions, plugin settings
and project configuration without changing files, run the diagnostic.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:doctor
```

Run `pnpm nx generate @hao-nx-toolkit/asyncapi:init --models` to add Modelina, or
`pnpm nx generate @hao-nx-toolkit/asyncapi:init --governance` to register the
governance project. Use `--skipInstall` to review the manifest changes before
installing dependencies and `--dry-run` to preview the generator changes.

## Customize a new contract

The quickstart creates a single AsyncAPI 3.0.0 YAML file and a local Spectral
ruleset. To keep payload schemas in separate files, use `--layout=modular`.
This command creates a second contract in JSON.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:contract --name=shipping-events --layout=modular --format=json
```

The default directory is `contracts/asyncapi/<name>`.

## Nx project tags

To assign Nx tags, pass `--tags=team:shipping,scope:orders` when you create a project
with `contract`, `adopt`, `models`, `template`, or `init --governance`. Omit `--tags` to leave the field unset.
Adopting an existing project preserves its tags.

## Adopt an existing contract

Adopt an existing project by name or use `--name` and `--directory` for a
standalone contract. Both entry and optional ruleset paths are relative to
the project.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:adopt --project=existing-events --entry=events.yaml --ruleset=.spectral.yaml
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
as rulesets that load custom JavaScript functions or module-based extensions.
With [graph diagnostics](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/contract-diagnostics.md) enabled via `onGraphError: "report"`, the graph reports missing or malformed local
rulesets and retains dependencies from the other extensions it can read.
The graph also reports inferred AsyncAPI targets replaced by another plugin.
Known contract dependencies remain visible when targets conflict. Set distinct
target names in `nx.json` and give each generator a separate output directory.
Spectral resolves extensions that cannot be enumerated when lint runs.

Track the ruleset and its local extensions in Git. Changes to those files
block both Git compatibility checks. If the files are unchanged but rely on
modules or custom functions, you can [allow a warning](#compatibility-and-contract-inventory).
This setting has no effect on the `lint` task.

Consumers can import `resolveAsyncApiContract`, `createBundleDependency`, and
`createBundleInput` from `@hao-nx-toolkit/asyncapi/devkit`. They describe the
resolved contract and use its bundle target and output for task configuration.

## Generate Go and Java models

The models generator adds pinned Modelina to the workspace on demand. Each model project
declares its input contract and owns its output directory.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:models --contract=order-events --name=order-go --language=go --package=events
pnpm nx generate @hao-nx-toolkit/asyncapi:models --contract=order-events --name=order-java --language=java --package=shop.events
pnpm nx run order-go:codegen
pnpm nx run order-java:codegen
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
outputs.

### Local code generation templates

Copy the [Go ports template](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/asyncapi-only/templates/go-ports/)
to `tools/templates/go-ports`. Replace `example.com/shop` with the module path
from your `go.mod`. This example uses the `order-go` models created above.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:template --name=order-ports \
  --contract=order-events --template=tools/templates/go-ports \
  --modelProject=order-go \
  --parameters='{"package":"orderports","role":"publisher","modelImport":"example.com/shop/libs/generated/asyncapi/order-go/generated"}'
pnpm nx run order-ports:codegen
```

The directory must contain `template.cjs` and `parameters.schema.json`.
The CommonJS module exports a synchronous or async function that receives the
parsed bundle and the parameters object. Return an object mapping relative
`.go` or `.java` paths to source text. Separate nonempty filename segments with
dots. Each segment and directory name may contain ASCII letters, digits,
underscores, and hyphens. Valid paths include `events.go`,
`orders/events.v1.gen.go`, and `events.gen.java`. Paths such as `.events.go`,
`events..go`, `../events.gen.go`, `/events.gen.go`, and `events.gen.ts` are
invalid. Two paths that differ only in case, such as `events.gen.go` and
`Events.gen.go`, also cause generation to fail.

The template executes as trusted workspace code. Keep rendering deterministic
and read only the supplied bundle, template directory, and declared package
dependencies.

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
build with both generated projects available. The Go ports template uses `send` for the Publisher and `receive` for the Handler.

## Compatibility and contract inventory

Set `NX_BASE` to the Git commit you want to compare against in CI.
Use the first command for a Git comparison or the second for a saved bundle.
For release checks, compare against a trusted, self-contained AsyncAPI 3.0.0 bundle.
The default Git ref is `origin/main`. The comparison resolves the ref again on every
run and reconstructs the historical contract together with its tracked references.
Fetch the baseline and sufficient history if a shallow checkout cannot resolve it.

```sh
pnpm nx run order-events:breaking --against="$NX_BASE"
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --format=json '--reportFile=reports/{protocol}/{projectName}.json'
```

Enable governance once, then run the inventory check against a Git baseline in CI.

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:init --governance
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE"
```

Run the governance target independently of `nx affected` so removed projects are
still checked. Governance checks both inventories and compares the contents of
explicitly renamed contracts. Both Git checks also review the
effective analyzer and tracked override rules. The inventory check covers
managed contracts outside the affected set. For a rename, set `renames` in the AsyncAPI plugin's
`options.breaking` in `nx.json`, mapping the historical name to the current name.
Keep that mapping one-to-one. If the project name is unchanged, the comparison
reads the entry declared in the historical project automatically. Use
`--baselineEntry=contracts/archive/orders.yaml` to select an explicit entry inside
the Git snapshot.

Workspace defaults belong in the plugin's `options.breaking` in `nx.json`.
Set project defaults in `metadata.asyncapi.breaking` next to `entry` in
`project.json` or the `nx` object in `package.json`. Command-line values take
precedence over project and workspace defaults. Each policy field inherits independently. The plugin
also reads legacy `metadata.asyncapiBreaking`. To migrate, move its fields
into `metadata.asyncapi.breaking`, including any existing baseline options.
If both are present, the nested configuration takes precedence.

A baseline selection at a higher level replaces the lower-level selection.
Use only one of `against` and `baselineFile` at any one level. The default
`onMissingBaseline=fail` detects an absent baseline. Use `skip-new` with a
readable Git inventory that proves the contract is new and accounts for all
removed names. Inventory removals and changes to scan scope, ignore rules or
lint policy can block the task even in warning mode.

If your only blocker is `lint-policy-unverifiable`, you can keep the finding
as a warning in `breaking` and `check-deletions`. In the AsyncAPI plugin's
existing `options.breaking` in `nx.json`, add the following field alongside
your other settings.

```json
{
  "governance": { "lintPolicyUnverifiable": "warn" }
}
```

The default is `fail`. Both Git checks use the **current workspace** setting
even with `policy.source=baseline`. The option applies only to unchanged
lint rulesets with dependencies the checks cannot verify. Changed rules,
invalid inputs and other blocking findings still fail the task.
See [lint policy governance](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-governance.md#warn-when-a-lint-policy-cannot-be-verified).

The default `policy.mode=enforce` fails on breaking findings and
requires review of unclassified findings. Set `policy.mode=warn` for a
contract whose producers and consumers deploy together. Unless explicitly configured, `policy.unclassified` defaults to
`warn` in warning mode and `error` in enforcement mode. An explicit value
inherited from the workspace still applies when you change only `mode`.
The report still contains breaking findings. To allow known breaks while retaining strict
review of unclassified changes, configure the project as follows.

```json
{
  "metadata": {
    "asyncapi": {
      "entry": "asyncapi.yaml",
      "breaking": {
        "policy": { "mode": "warn", "unclassified": "error" }
      }
    }
  }
}
```

With the default `policy.source=current`, you can override one run with `--policy.mode=warn` or `--policy.unclassified=warn`.
Invalid inputs, missing required baselines, unavailable tools and report
write errors always fail the check.

### Use the policy committed at the Git baseline

`policy.source` defaults to `current`. Set it to `baseline` in workspace
defaults, in a contract project's breaking settings, or on the command
line. Pin both the selector and the comparison SHA in protected CI.

```sh
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --policy.source=baseline
pnpm nx affected -t breaking --against="$NX_BASE" --policy.source=baseline
```

Baseline mode reads the contract inventory and the content policy fields
`mode` and `unclassified` from the same resolved
Git commit as the comparison documents. Each field inherits from that
historical project, then its historical workspace registration, then plugin
defaults. This also applies to a project moved to another directory and to a
verified rename. The newly committed policy takes effect when that commit
becomes the comparison baseline. A verified new project that uses
`skip-new` reports `enforce` and `unclassified=error`.

Use a Git baseline for this mode. Use `baselineFile` with current policy.
If you pass `baselineEntry` with baseline policy, it must match the tracked
entry declared by the historical project. Remove CLI `policy.mode` and
`policy.unclassified` overrides when using baseline policy.

Protect the CI configuration, comparison SHA and selector so a change under
review cannot choose its own policy. Control task selection, tool versions,
and lint rules separately. A change to the effective analyzer (including a
CLI switch) or tracked override rules can block a Git check even in warning
mode. See [compatibility settings review](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-governance.md).

### Message and operation compatibility

The default analyzer is `builtin`. Upgrading from 0.8.0? Keep the `$id`
values your lint rules require. A valid identifier that leaves reference
targets unchanged no longer hides a type change. An edit that can redirect
a `$ref` still needs review if the targets cannot be determined.

For example, changing `code` from a string to an integer breaks both
directions, even if the payload requires a nonempty `list` whose items
must match exactly one of `string` or `integer`. The list can contain
`["hello"]` in both revisions. See the [0.9.0 upgrade guide](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/releases/0.9.0.md)
for the complete example and the [shadow mode](#preview-semantic-decisions-in-shadow-mode)
instructions to inspect proposed decisions alongside active results.

Upgrading from 0.6.0? The default `breaking.payloadAnalyzer=builtin` can
change the result of a check without any change to your policy. If you
previously allowed unclassified edits, a type change can now fail CI.
For upgrades from 0.5.0, first rerun `pnpm nx g @hao-nx-toolkit/asyncapi:init`
to install `@asyncapi/diff@0.6.1` and commit the dependency and lockfile changes.

The official diff engine compares validated,
dereferenced AsyncAPI 3.0.0 documents for Git baselines, saved bundles and
governed renames. The built-in analyzer compares payloads and headers
independently, including when both reference the same schema. For a matched
`send` operation, every current output must satisfy the baseline schema. For
a matched `receive` operation, every baseline input must satisfy the current
schema. A shared schema can have a different classification for each operation.

An operation selects its declared messages or all channel messages when it
omits the selection. Adding a distinguishable event breaks a sender, and
removing one breaks a receiver. Reordering a selection or switching to an
equivalent selection is compatible when the reference targets establish
identity. A matched action reversal or channel address change is breaking.
The analyzer keeps native evidence and applies the compatibility policy to
the reconciled result. For Kafka keys and AMQP destinations, see
[which bindings are checked](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-bindings.md).

An operation's reply selects its declared messages or all messages on its
reply channel. The analyzer checks reply headers and payloads in the
opposite direction from the primary exchange. Removing a reply or changing
its fixed destination breaks the contract. Changes to dynamic routes
require review when the destination cannot be established.

A selected message uses its own `contentType` or inherits the document's
`defaultContentType`. The analyzer reports changes to the effective encoding
and to declared correlation ID locations. Removing a correlation ID or moving
it between supported required fields is breaking. Other changed expressions
require review when the lookup cannot be established. Editing a correlation
ID description or making an inherited encoding explicit preserves the
effective contract.

The built-in analyzer checks a [subset of schema constraints](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-schema.md)
for AsyncAPI 3.0.0 Schema Objects and explicit
[JSON Schema Draft 07 payloads](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-formats.md). It compares scalar constants and
enums, type unions, numeric bounds and multiples, string lengths, array and
object cardinality, homogeneous items, property schemas, and supported
compositions. Schema annotations are documentation. A data property named
`description` follows ordinary property rules.

See the [AsyncAPI 3.0.0 rule catalog](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi/coverage/3.0.0.md)
for per-field coverage, toolkit rule IDs and limits on dialects, recursive
references, traits and protocol bindings. The
[upgrade guide](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi/upgrade.md) covers changes since v0.7.0.

| Change from baseline to current                                  | `send`     | `receive`  |
| ---------------------------------------------------------------- | ---------- | ---------- |
| Change a data property `id` from string to integer               | Breaking   | Breaking   |
| Add a value to a string enum                                     | Breaking   | Compatible |
| Make an existing optional property required                      | Compatible | Breaking   |
| Add optional `note: string` to an open object                    | Compatible | Breaking   |
| Add optional `note: string` to an object closed in both versions | Breaking   | Compatible |

These are semantic verdicts for one change at a time. A native break
that conflicts with a compatible verdict still requires review.
An open object already accepts `{"note": 42}`. A receiver that now requires
`note` to be a string when present would reject that previously valid input.

When the analyzer cannot resolve a material change for a matched use, the
change requires review unless the native diff already reports a break.
An ambiguous message selection can require review. Unrelated native edits
retain their own classifications. The plugin follows local JSON
Pointer `$ref` chains in each revision's bundle through operations, channels,
messages and payload schemas. It tracks aliases at nested property, item,
additional-property and composition positions. The
operation's reference identifies the selected channel or message key even
when several keys resolve to the same object. An older flattened bundle can
still be compared. Missing evidence for a changed header can require review.
Other component edits retain their native classification when the analyzer
cannot establish a relationship to a selected message.

Set `payloadAnalyzer` in the workspace plugin's `options.breaking`, in a
project's `metadata.asyncapi.breaking`, or with the executor option. Project
settings override the workspace and a CLI value overrides both. Select
`none` for native content classifications. Both modes validate the
inputs. With a saved bundle and current policy, run each command separately
and compare `classification`, `classificationSource`, `nativeEdits` and
`semanticResult`. Replace the example path with your saved baseline.

```sh
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --policy.source=current --payloadAnalyzer=none --format=json
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --policy.source=current --payloadAnalyzer=builtin --format=json
```

For Git comparisons, changing the analyzer from the baseline setting can
produce a separate `payload-analyzer-changed` finding. To inspect a proposal
while keeping the active analyzer, use `--shadow=true` on its own.

This registration uses the migration switch as a workspace default.

```json
{
  "plugins": [
    {
      "plugin": "@hao-nx-toolkit/asyncapi",
      "options": { "breaking": { "payloadAnalyzer": "none" } }
    }
  ]
}
```

For matched uses without an override, the effective classification follows
this table. The outcomes assume the default enforcement policy.

| Native classification        | Proven incompatible | Proven compatible    | Unresolved material change |
| ---------------------------- | ------------------- | -------------------- | -------------------------- |
| Breaking                     | Breaking, fail      | Unclassified, review | Breaking, fail             |
| Non-breaking or unclassified | Breaking, fail      | Non-breaking, pass   | Unclassified, review       |
| No matching native edit      | Breaking, fail      | No finding           | Unclassified, review       |

Under default enforcement, a finding marked unclassified fails for review.
Explicitly matched overrides take precedence within their scope, including
overrides set to `unclassified`. An override on a referenced path applies to
uses that reach that path in both revisions. A rule at a selected message
alias can affect just that use, and a rule at a shared definition can affect
every use that reaches it. The report retains the original native paths as
evidence for each effective finding. Git baselines, saved bundles and
verified renames use the same reconciliation. Policy applies to the resulting
classification and determines whether it passes, warns or fails.

To treat address edits as non-breaking, save the following JSON as
`diff-rules.json` in the contract project root and set
`"overrideFile": "diff-rules.json"` inside `metadata.asyncapi.breaking`. Project paths resolve from the project root.
Workspace and CLI paths resolve from the workspace root. For declared
renames, governance reads the effective override of the current project.
The file is a JSON object with native JSON Pointer patterns and a
classification for each change kind. For paths below the rules provided by
the native engine, declare each missing parent pattern as well so the
native matcher can reach the leaf.

```json
{
  "/channels/*/address": {
    "add": "non-breaking",
    "remove": "breaking",
    "edit": "non-breaking"
  }
}
```

### Preview semantic decisions in shadow mode

Run a normal comparison and repeat it with `--shadow=true` to see what the
built-in analyzer proposes for the same baseline, revision and effective policy.

```sh
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json --shadow=true
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --format=json --shadow=true
```

Shadow mode is opt-in. Set `shadow: true` in the breaking defaults or project
settings to enable it persistently. Override it with `--shadow=false`. It works
with a Git baseline or saved bundle. The governance target previews content
changes for verified renames only.

The active findings, overrides, status, decision and task exit still follow the
normal comparison. Each JSON `shadow` row includes both the active findings
associated with a change and the proposed semantic classification and
policy action. The analyzer compares matched payload uses independently of
native edits, even when a native decision is conclusive or the edit is absent.
An empty `native` list means no matching native edit. A native `non-breaking`
entry records an explicit native decision. Several native paths can be listed
as evidence for a single operation and constraint. Text reports show the same
comparison and reason. `payloadAnalyzer=none` preserves native-only active
findings while `--shadow=true` still previews the built-in analyzer. Invalid
inputs and execution failures fail the task without a completed preview.

### Compatibility reports

Use the [JSON report contract](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi/report-contract.md) for
stable field meanings and archived comparisons.

```sh
pnpm nx affected -t breaking --against="$NX_BASE" --format=json --reportFile='dist/reports/{protocol}/{projectName}.json'
```

Nx affected selection chooses which projects run, while `against` sets the
comparison baseline. In a report, `status` describes what the comparison
detected and `decision` describes the final policy outcome. Use `success`
to obtain the matching Nx result. Findings include the effective `classification`, its `classificationSource`,
and the policy `action`. When a native edit exists, look for
`nativeClassification`, `nativeAction`, `path`, and its available `before` and
`after` values. Findings that reconcile aliases also list the original
edits in `nativeEdits`. For schema findings, check the rule ID, operation, direction and
schema-relative path. Supported breaks can include a
[validated example](https://github.com/hao0731/hao-nx-toolkit/blob/main/docs/asyncapi-examples.md)
in `counterexample`. If the analyzer cannot validate an example, the
decision still applies.

Reports include the baseline, current revision, effective policy and native
comparison engine. The policy includes its selected `source`. With baseline
policy, `policyOrigin` records the commit, historical project when present,
and whether each field came from the project, workspace or defaults. A verified
new project reports the reason `new-project`. Governance reports include
`projectPolicies` for each compared rename and attach the applicable policy
to its content findings. Text output includes policy provenance, effective
classification and semantic context. Saved reports are JSON. For `order-events`, the command above writes
`dist/reports/asyncapi/order-events.json`. With only `{projectName}`, the
filename includes the `asyncapi-` prefix. Without `{projectName}`, the
plugin appends a protocol and project suffix before the extension.

## Connect a consumer and check generated files

```sh
pnpm nx generate @hao-nx-toolkit/asyncapi:connect --consumer=orders --generated=order-go --targets=build,test
pnpm nx run orders:build
pnpm nx run order-go:check-generated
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

The [standalone AsyncAPI example](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/asyncapi-only/) runs a Go
consumer that builds and tests against generated models.
