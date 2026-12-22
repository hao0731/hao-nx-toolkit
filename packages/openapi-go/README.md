# OpenAPI Go for Nx

Generate Chi, standard-library HTTP, or Echo v5 servers, clients, and standalone Go models from a Core contract. Install the matching Toolkit release of Core and Go adapter with stable Nx `^23.2.0 || ^24.0.0`. The compatibility workflow tests Nx 23.2.0, 23.2.1, 23.3.0, and 24.0.0.

## Install and generate

```sh
pnpm nx add @hao-nx-toolkit/openapi
pnpm nx add @hao-nx-toolkit/openapi-go
pnpm nx g @hao-nx-toolkit/openapi-go:doctor
```

For manual or tarball installation, run the two `init` generators in that order. Go `init` accepts `--skipFormat` (false by default). Use oapi-codegen 2.9.0 on PATH or pin its path or Go module as shown below. The tested fixture uses Go 1.26.2, oapi-codegen runtime 1.10.0, and chi 5.2.5. Put `gofmt` from your Go installation on PATH so the adapter can check generated Go syntax. Generated code belongs in a Go module. The adapter consumes OpenAPI 3.0.x documents.

Go generators check that Nx can see every configuration file they plan to write. If Nx ignores a file, update the relevant ignore rule or choose another project directory. Ephemeral output can still be ignored.

With an existing Core contract named `shipping-api` and Nx projects `shipping-service` and `storefront`, run the generators and then invoke the services' targets.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:server --contract=shipping-api \
  --package=shippingserver --consumer=shipping-service
pnpm nx g @hao-nx-toolkit/openapi-go:client --contract=shipping-api \
  --package=shippingclient --consumer=storefront
pnpm nx g @hao-nx-toolkit/openapi-go:models --contract=shipping-api --package=shippingmodels
pnpm nx run-many -t codegen
pnpm nx build shipping-service
pnpm nx test storefront
```

| Option            | Behavior                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `contract`        | Required Core project name.                                                                                                         |
| `name`            | Generated Nx project name, default `<contract>-<role>-go`.                                                                          |
| `directory`       | Workspace-relative project root, default `libs/generated/go/<name>`.                                                                |
| `package`         | Go package name, default derived from the project name.                                                                             |
| `tags`            | Optional comma-separated Nx project tags.                                                                                           |
| `outputDirectory` | Project-relative directory dedicated to generated output, default `generated`.                                                      |
| `generatedMode`   | `committed` by default or `ephemeral`.                                                                                              |
| `consumer`        | Optional Nx project whose existing `build` and `test` targets depend on generation.                                                 |
| `framework`       | Server only. `chi` by default. Also accepts `std-http` and `echo5`.                                                                 |
| `strict`          | Server only. Generate the Strict Server wrapper by default. Set false for the non-strict handler API.                               |
| `models`          | Server only. True by default. False is supported for a non-strict server with an inline contract free of references and parameters. |

Client scaffolding enables Go model types and the HTTP client. The standalone models project enables native `output-options.skip-prune` to retain schemas that no operation references. To connect an existing generated project to specific consumer targets, use the idempotent generator below. `--targets` defaults to `build,test`.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=storefront \
  --generated=shipping-api-client-go --targets=build,test
```

After changing `codegenTargetName` or the native output filename, rerun `connect` for each connected Consumer target. The generator replaces prerequisites and inputs it recorded when connecting the targets. Run `doctor` to find stale connections and the commands to refresh them. If a connection predates this tracking or has manually configured entries, review the entries reported by `connect`, remove obsolete ones from the Consumer configuration, and rerun the command.

## Generate an Echo v5 server

With oapi-codegen v2.9.0 on PATH and an existing OpenAPI 3.0.x contract named `shipping-api`, run the following commands from the workspace root. Use a contract with an operation that references a schema to generate both the handlers and a model. The generator enables models and the strict wrapper by default. Pass `--strict=false` to generate the Echo handlers without the wrapper.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:server --contract=shipping-api --framework=echo5
pnpm nx run shipping-api-server-go:codegen
```

The example uses Go 1.26.2. If the generated package is already inside a Go module, omit the `go mod init` line and add the dependencies to that module.

```sh
(
  cd libs/generated/go/shipping-api-server-go
  go mod init example.com/shipping-server
  go get github.com/labstack/echo/v5@v5.5.0 github.com/oapi-codegen/runtime@v1.10.0
  go build ./generated
)

git add libs/generated/go/shipping-api-server-go/generated/server.gen.go
pnpm nx run shipping-api-server-go:check-generated
```

Commit the generated Go file together with the scaffold and the module's `go.mod` and `go.sum`.

## Nx project tags

To assign Nx tags, pass `--tags=team:shipping,scope:orders` when you create a project
with `server`, `client`, or `models`. Omit `--tags` to leave the field unset.

## Configure generation

The generated `openapi-go.json` contains the `contract` project name, project-relative `config` path (`oapi-codegen.yaml`), project-relative `outputDirectory`, and `generatedMode`. Edit generator settings in the native YAML. Its `output` must name a Go file in the dedicated output directory. Keep the output outside nested projects and other generated directories. Choose a workspace-relative output path that does not start with `!` or contain parentheses, since Nx 23.2 cannot safely cache those paths. The package ships the manifest schema at `dist/config/openapi-go.schema.json`.

```json
{
  "contract": "shipping-api",
  "config": "oapi-codegen.yaml",
  "outputDirectory": "generated",
  "generatedMode": "committed"
}
```

Paths in `output-options.user-templates` are relative to the generated project. For shared templates, add the owning project to the generated project's `implicitDependencies` and use the relative file path. For example, a project at `libs/shipping-server` can declare `"implicitDependencies": ["go-templates"]` in its Nx project configuration and use this native setting.

```yaml
output-options:
  user-templates:
    imports.tmpl: ../go-templates/imports.tmpl
```

Keep template files visible to Nx. A change selects the generators that declare the shared project as a dependency and invalidates their codegen cache entries.

Set `codegenTargetName` and `checkGeneratedTargetName` in the adapter's `nx.json` plugin options to customize the target names. They default to `codegen` and `check-generated`. The adapter follows Core's configured bundle target and bundle directory.

```json
{
  "plugin": "@hao-nx-toolkit/openapi-go",
  "options": {
    "codegenTargetName": "generate-go",
    "checkGeneratedTargetName": "verify-go"
  }
}
```

Code generation and drift checks use the same tool source. The default is `oapi-codegen` on PATH. Either set target `options.binary` to an absolute or workspace-relative executable path, or set `options.goTool` to use a pinned module tool. The tool module defaults to the generated project's root. Use `{ "moduleDirectory": "." }` for a tool declared in the workspace's root module.

```sh
pnpm nx run shipping-api-server-go:codegen --binary=./tools/oapi-codegen
go get -tool github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0
```

After declaring the Go tool, add `"options": { "goTool": { "moduleDirectory": "." } }` to the generated project's codegen target. Commit that module's `go.mod` and `go.sum`. Put persistent tool selection on the codegen target so consumers and drift checks inherit it.

### Generate from the contract entry

Set `"source": "entry"` in `openapi-go.json` to retain external document references for native Go type sharing. Generation and committed-output checks still schedule the contract's bundle prerequisite. With `"source": "bundle"` or the default configuration, both targets consume the self-contained bundle.

If the entry contains `$ref: '../shared/openapi.yaml#/components/schemas/Problem'`, add the same document path to the native `oapi-codegen.yaml` import mapping. Use `-` when the referenced Go type is supplied in the current package.

```yaml
import-mapping:
  ../shared/openapi.yaml: example.com/shipping/shared/generated
  ./local-types.yaml: '-'
```

Keys are the document portion of each reference as written, including any `./` prefix. The referenced files must be regular workspace files visible to Nx. Add the Nx projects that own referenced files to the **contract project's** `implicitDependencies`. Keep remote and absolute references and symlink aliases out of the contract graph.

When the mapped package is ephemeral, connect **both generated Go projects** to any consumer build or test that needs them after checkout. The Go import path selects a Go package. The consumer's Nx task connections schedule generation of that package.

```sh
pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=storefront \
  --generated=shared-models-go --targets=build,test
pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=storefront \
  --generated=shipping-api-client-go --targets=build,test
```

A shared schema such as `Problem` can come from a models project. Sharing whole response or request body components with a strict server can require strict generation in the referenced package to supply the component's Go types.

## Generated files, cache, and affected

Committed mode keeps generated Go files under version control and adds an uncached, read-only `check-generated` target. On a drift failure, run the reported codegen command and stage the expected generated files. Remove obsolete files from the dedicated directory. In CI, run drift checks before tasks that may regenerate those files.

Keep cached output directories dedicated to files generated by oapi-codegen. Move hand-written files outside the directory to use the cache. If they must stay alongside generated files, set `cache: false` on the codegen target so the generator can preserve them without restoring directory contents from cache.

Ephemeral mode ignores the output directory and leaves configuration in Git. A connected consumer's build or test schedules the applicable bundle and codegen tasks even after a clean checkout. See the [Go example](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/openapi-go/) and [GitLab merge request workflow](https://github.com/hao0731/hao-nx-toolkit/tree/main/examples/gitlab/).

Run `doctor` to find the selected tool, module, target names, and incomplete consumer settings. Use `pnpm nx show projects --affected --base=<ref> --head=HEAD` to inspect affected projects and `pnpm nx run shipping-service:build --graph` to inspect task order. Nx 24 can display additional cache hits when planning affected targets. Compare the actual executed tasks when diagnosing unexpected generation. Codegen hashes the bundle prerequisite, selected source mode, native config, template inputs, tool identity, and package versions. Entry mode also hashes the paths and contents of the entry and every reachable document. A build that reuses identical generated bytes can legitimately hit cache. Use `--skip-nx-cache` to compare a fresh run when troubleshooting.

Effective tool selection uses the Nx 23/24 executor hasher API. Nx 24 may print a deprecation warning for that API. Nx 25 is outside the supported peer range.
