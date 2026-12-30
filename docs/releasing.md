# Releasing Hao Nx Toolkit

This guide is for maintainers. To install a plugin in your own workspace, start with the [plugin guide](../README.md#choose-a-plugin).

## Current fixed release group

The group includes `golang`, `project-boundary`, `openapi`, `openapi-go`, `asyncapi`, and `protobuf`. Nx builds all six in the pre-version command. AsyncAPI and Protobuf can each be installed from a local tarball and share the workspace with the OpenAPI plugins. Keep their package versions aligned. The Go adapter's Core peer uses `workspace:^` in the source manifest. Create its release artifact with `pnpm pack` to replace that protocol with the matching Toolkit version range.

```sh
pnpm nx release version --printConfig=all
pnpm nx run-many -t build -p golang,project-boundary,openapi,openapi-go,asyncapi,protobuf
artifacts="$(mktemp -d)"
for plugin in golang project-boundary openapi openapi-go asyncapi protobuf; do
  pnpm --dir "packages/$plugin" pack --pack-destination "$artifacts"
done
(cd "$artifacts" && shasum -a 256 *.tgz > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
for archive in "$artifacts"/*.tgz; do
  npm publish --dry-run --access public "$archive" || exit 1
done
```

Inspect all six archives for their manifests, entry points, types, applicable executor and generator collections, schemas, README, and license. OpenAPI Core, AsyncAPI, and Protobuf also expose `./devkit`. Record SHA-256 digests of the archives used in clean consumer verification and ensure their dependency declarations contain no unresolved `workspace:` protocols. Use the [contract tool versions and commands](./contracts-tools.md) when repeating generation or interoperability checks. Test the exact artifacts in a fresh consumer by passing the local archive paths to [the example scripts](../examples/README.md) in place of the npm downloads and run the installed-package matrix specified by [CI](../.github/workflows/ci.yml). Linux and Windows jobs validate different paths. Record the actual platform, package manager, and Nx version for each run.

For the standalone tool versions, commands and limitations, see the
[contract tool smoke test](../tools/contracts-smoke/README.md).

### Check the AsyncAPI rule catalog

Run `node tools/asyncapi-coverage/check.mjs` from the repository root. It checks
the [field table](./asyncapi/coverage/3.0.0.md) against the independent
[inventory](./asyncapi/coverage/3.0.0-fields.json) for missing, duplicate
or unknown entries, invalid labels and missing explanations. Pass a file
path or `-` for standard input to check an alternate table.

### Verify Golang and Project Boundary

From the repository root, run the package checks and installed-package tests. Repeat the second command for each Nx version in the CI matrix.

```sh
pnpm nx run-many -p golang,project-boundary -t lint test build typecheck
TOOLKIT_E2E_NX_VERSION=24.0.0 pnpm nx run-many -p golang-e2e,project-boundary-e2e -t e2e
```

The suites install packed plugins into temporary workspaces with strict peer checks. They verify Nx resolution at the workspace root, CLI, plugin and devkit. Golang checks generated files with Go and `gofmt`, including Gin and Echo handlers. Project Boundary tests discovery, affected selection and reports across the matrix because the discovery helpers in `@nx/devkit/internal` carry no public API compatibility guarantee.

### Verify publication

For future releases, use `pnpm pack` for all six packages so the published exports resolve to compiled files. Verify `SHA256SUMS` and run `npm publish --dry-run` on each file. Publish OpenAPI Core before the Go adapter and verify the adapter declares the matching Core peer range. Compare the registry integrity and `latest` tag with each local artifact before marking the release complete.

After publication, check each package against the public registry. For example, run `npm view @hao-nx-toolkit/openapi dist-tags time --json --registry=https://registry.npmjs.org/`. Use the version's own timestamp in `time`, converted to Asia/Taipei. Update the [compatibility table](../README.md#nx-version-compatibility), release notes and changelogs for the packages released. Keep older entries tied to their publication dates.

## 0.9.0 release

All six plugins were published to npm on **2026-12-30 (Asia/Taipei)**.
The registry downloads and the [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.9.0)
archives matched the files from [`02b6aff`](https://github.com/hao0731/hao-nx-toolkit/commit/02b6affcff8cfcaf80d151d78244587f1a8dcedb)
byte for byte. [PR #56](https://github.com/hao0731/hao-nx-toolkit/pull/56)
records the SHA-256 checksums. The [release checks](https://github.com/hao0731/hao-nx-toolkit/actions/runs/52635831340)
passed on Linux with Nx 23.2.0, 23.2.1, 23.3.0 and 24.0.0, on Windows with npm
and in both Protobuf Docker jobs. A fresh npm installation on macOS arm64
with Nx 24.0.0 and strict peer checks passed the
[upgrade guide](./releases/0.9.0.md) examples in both directions.

## 0.8.0 release

All six plugins were published to npm on **2026-12-29 (Asia/Taipei)**. Registry downloads matched the SHA-256 checksums in [PR #50](https://github.com/hao0731/hao-nx-toolkit/pull/50) and the archives from commit [f4cb4f0](https://github.com/hao0731/hao-nx-toolkit/commit/f4cb4f01cf93abc0efa2369bc4ff4f4b07d43da9) byte for byte. See the [upgrade guide](./releases/0.8.0.md) and [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.8.0).

## 0.7.0 release

All six plugins were published to npm on **2026-12-28 (Asia/Taipei)**. Registry downloads matched the SHA-256 checksums in [PR #30](https://github.com/hao0731/hao-nx-toolkit/pull/30) and the verified archives from commit [364a69f](https://github.com/hao0731/hao-nx-toolkit/commit/364a69f656436161ecb4f30695e3bd2fb6d28a05) byte for byte. See the [upgrade guide](./releases/0.7.0.md) and [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.7.0).

## 0.6.0 release

All six plugins were published to npm on **2026-12-27 (Asia/Taipei)**. Each registry archive matched the SHA-256 digest in [PR #25](https://github.com/hao0731/hao-nx-toolkit/pull/25) and the corresponding local archive byte for byte. See the [0.6.0 release notes](./releases/0.6.0.md) for upgrade guidance and validation.

## 0.5.0 release

All six plugins were published to npm on **2026-12-23 (Asia/Taipei)**. The registry archives matched the recorded SHA-256 checksums in `tmp/releases/0.5.0/SHA256SUMS`. See the [0.5.0 release notes](./releases/0.5.0.md) for upgrade guidance and validation.

## 0.4.0 release

All six plugins were published to npm on **2026-12-22 (Asia/Taipei)**. The registry downloads matched the inspected archives in `tmp/releases/0.4.0/` byte for byte and by SHA-512 integrity. See the [0.4.0 release notes](./releases/0.4.0.md).

## 0.3.1 release

Golang and Project Boundary were published to npm on **2026-11-22 (Asia/Taipei)**. This [patch](../CHANGELOG.md#031-2026-11-22) fixed Project Boundary resolution with the `@org/source` condition.

## 0.3.0 release

Golang and Project Boundary were published to npm on **2026-10-23 (Asia/Taipei)**. The inspected tarballs from preparation commit `28a664b` match registry downloads byte for byte and by SHA-512 integrity. All four compatibility matrix versions passed installed-package E2E; public-registry smoke tests passed on Nx 23.2.0 and 24.0.0. See the [release notes](./releases/0.3.0.md), including dependency-audit limitations. Artifacts are retained in `tmp/releases/0.3.0/`. The commits and annotated `v0.3.0` tag have been pushed. The [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.3.0) includes both tarballs and `SHA256SUMS`. Do not republish this version.

## 0.2.0 release

Version `0.2.0` was published to npm on **2026-10-18 (Asia/Taipei)** for both packages. See the [release notes](./releases/0.2.0.md), including the Nx baseline dependency-audit limitation.

The release was previewed with `pnpm nx release 0.2.0 --skip-publish --dry-run`. Separate Nx version and changelog commands prepared the fixed release group without automatic commits, tags, pushes, or staging. Both packed-package suites passed on Nx 23.2.0, 23.2.1, and 23.3.0, alongside unit, build, lint, typecheck, formatting, and package inventory checks.

The exact audited tarballs from preparation commit [`7953cd3`](https://github.com/hao0731/hao-nx-toolkit/commit/7953cd311481556a6185c623c8318ff25a209d49) were published after npm browser verification. Both public registry downloads match byte for byte and by SHA-512 integrity. A strict-peer public-registry smoke consumer passed on Nx 23.2.0, including Go model generation/compilation and workspace/project boundary reports. The [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.2.0) provides both tarballs and `SHA256SUMS`; only release-status documentation changes after the artifact build commit.

Do not repeat version preparation or publication for `0.2.0`. For a future release, use a new shared version, preview it first, validate and inspect the prepared artifacts, and publish those exact files. The older commands below are historical records.

<details>
<summary>Historical two-package release, validation and registry commands for 0.1.0</summary>

## Historical 0.1.0 record

The first public release, `0.1.0`, was published to npm on **2026-10-17 (Asia/Taipei)**: [@hao-nx-toolkit/golang@0.1.0](https://www.npmjs.com/package/@hao-nx-toolkit/golang/v/0.1.0) and [@hao-nx-toolkit/project-boundary@0.1.0](https://www.npmjs.com/package/@hao-nx-toolkit/project-boundary/v/0.1.0). See the [release notes](./releases/0.1.0.md).

**Do not rerun version preparation or publication for `0.1.0`.** The first-release commands below are a historical recipe. Both packages are fully published; a later release must use a new version. At that release, only those two projects belonged to Nx's fixed release group. The private repository root and E2E projects were excluded.

The published artifacts were built from commit [`615a781`](https://github.com/hao0731/hao-nx-toolkit/commit/615a781bbae0092367822fd48108f03d63f93876). Registry downloads match the audited tarballs byte for byte. The annotated `v0.1.0` tag has been pushed and identifies main commit [`ac01c48`](https://github.com/hao0731/hao-nx-toolkit/commit/ac01c487981463d0a94aaf1c0da69a2441697019), which differs from the artifact build commit only in publication-status documentation. The public [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.1.0) is complete; its assets are the two verified package tarballs and `SHA256SUMS`.

## Historical first-release prerequisites

- Use a clean checkout containing all reviewed release preparation changes. Commit those changes before preparing the local release. Confirm the branch and `git status --short`, and check that the intended `v0.1.0` tag does not already exist locally or on the release remote.
- Match CI: Node.js 24, pnpm 11.20.0, and Go 1.26.2. The workspace pins Nx 23.2.0; use `pnpm nx`, not a global Nx installation.
- Allow access to the npm registry and Go module proxy. E2E tests install packed packages into isolated consumers with Nx 23.2.0, 23.2.1, and 23.3.0 and compile generated Go with Gin v1.12.0 and Echo v5.0.0. Go is needed for these tests, although running the Go generators alone does not require it.
- Own or have publishing permission for the npm `@hao-nx-toolkit` scope and both package names. A GitHub repository name does not grant npm scope access. Confirm that neither `0.1.0` package version is already published before starting a new release.
- For interactive publication, have an npm account with 2FA configured and its browser/security-key or one-time-password verification available. Use the current npm CLI with the Node installation. Authenticate only when ready to publish; do not store tokens in repository files. See [npm scoped public package publishing](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/) and [npm 2FA](https://docs.npmjs.com/using-two-factor-authentication).

## Historical first-release validation

The commands below record validation before version preparation, starting from `0.0.1`. On a current `0.1.0` checkout, only the checks and package inspection remain repeatable; skip the release dry run and version preparation. They have already completed.

From the repository root on the reviewed preparation branch, compare formatting against the release base, following the pull-request CI check. The example uses `origin/main`; ensure that remote-tracking reference is available and current. If the preparation changes are already merged into main, use the commit before those changes as `--base` instead, so the intended release changes remain in the comparison.

```bash
pnpm install --frozen-lockfile
pnpm nx format:check --base=origin/main --head=HEAD
pnpm nx run-many -t lint build typecheck
pnpm nx run-many -t test --exclude='*-e2e'
for toolkit_nx_version in 23.2.0 23.2.1 23.3.0; do
  TOOLKIT_E2E_NX_VERSION="$toolkit_nx_version" pnpm nx run-many -t e2e -p golang-e2e,project-boundary-e2e || exit $?
done
pnpm nx release 0.1.0 --first-release --skip-publish --dry-run
npm pack ./packages/golang --dry-run --json
npm pack ./packages/project-boundary --dry-run --json
```

The checks match CI's split between static checks, unit suites, and installed-package E2E. CI runs all three consumer versions for both plugins on every pull request and main-branch push, independently of affected-project selection. `TOOLKIT_E2E_NX_VERSION` defaults to `23.2.0`; explicit values must be exact stable versions in `^23.2.0` (`>=23.2.0 <24.0.0`), with invalid values, ranges, and prereleases rejected. The test logs identify the selected version. Strict peer installs and runtime assertions check the actual Nx used by the consumer root, plugin, devkit dependency, and CLI, preventing a nested baseline Nx from masking a compatibility failure. Keep development and build dependencies, including `@nx/devkit`, pinned to the 23.2.0 baseline.

The declared peer range permits other stable Nx 23.x releases; only `23.2.0`, `23.2.1`, and `23.3.0` are currently verified. Add another exact version to CI and pass both suites before listing it as verified. The boundary initializer uses an isolated `@nx/devkit/internal` integration instead of deep Nx source imports. This remains an internal API dependency, so the range is not a guarantee that future internal APIs will remain unchanged.

The first-release dry run must select only `golang` and `project-boundary`, show both changing from `0.0.1` to `0.1.0`, and preview a workspace changelog, release commit, and `v0.1.0` tag. Inspect the output and exit code. Dry runs can build local artifacts and update caches, but must leave package versions and tracked source files unchanged and create no release tag. In restricted environments, set `NX_DAEMON=false NX_ISOLATE_PLUGINS=false` before the Nx commands if plugin workers cannot start.

The configured pre-version command builds just these plugins using pnpm. Inspect both package inventories for `package.json`, `README.md`, `LICENSE`, compiled `dist/index.js`, and `dist/index.d.ts`. Check that all paths referenced by `generators.json` and `executors.json` exist, including generator schemas, Go templates, and the boundary configuration schema. The `LICENSE` in each package must match the root MIT license. Do not include credentials or temporary consumer artifacts.

The publish roots are **`packages/golang` and `packages/project-boundary`**, each containing its manifest and compiled `dist/`. Publishing `dist/` alone omits package metadata and generator/executor registration files. The manifests set public access and `https://registry.npmjs.org/` explicitly.

## Historical local preparation

This transition from `0.0.1` to `0.1.0` is complete. The historical recipe was:

```bash
pnpm nx release 0.1.0 --first-release --skip-publish
```

This changes both manifests to `0.1.0`, updates the lockfile as needed, generates the root `CHANGELOG.md`, and creates a local release commit and `v0.1.0` tag. Nx Release is configured with `git.push: false`, so this step does not push. `--skip-publish` is essential: it skips npm publication. Do not run this non-dry-run step merely to validate the preparation PR.

Review the generated changelog against the release notes, the release commit, the tag, and any lockfile changes. Check the package versions and rerun package inventory inspection and the full checks on the prepared release. If corrections are needed, finalize the corrected release commit and ensure the local tag points to that exact commit before publication. Mark the release notes and compatibility entry as released only after successful publication.

Keep the prepared release checkout and build artifacts available until both packages have been published and verified. Running version preparation again is unnecessary after this point.

## Completed publication from verified tarballs

For `0.1.0`, publication used the already built and audited `.tgz` files from artifact build commit `615a781`, rather than rebuilding or repacking from a later checkout. Each artifact was submitted with `npm publish <verified-tarball.tgz> --access public --registry=https://registry.npmjs.org/`, using its exact audited file:

- `hao-nx-toolkit-golang-0.1.0.tgz`
- `hao-nx-toolkit-project-boundary-0.1.0.tgz`

These are historical publication commands, not instructions to publish `0.1.0` again. Browser-based npm 2FA was completed during publication. Registry visibility can lag during npm scanning; check the version and integrity rather than retrying publication solely because it is not immediately visible.

Both versions and their `latest` tags were verified on the public registry, and the downloaded tarballs were compared byte for byte with the audited artifacts. These read-only checks remain repeatable:

```bash
npm view @hao-nx-toolkit/golang@0.1.0 version dist.integrity --registry=https://registry.npmjs.org/
npm view @hao-nx-toolkit/project-boundary@0.1.0 version dist.integrity --registry=https://registry.npmjs.org/
```

Before publication, 199 unit tests and 78 packed-artifact E2E checks passed across Nx 23.2.0, 23.2.1, and 23.3.0. A separate strict-peer installation from the public registry and smoke test passed on Nx 23.2.0, including package entrypoints, Go model generation and compilation, and boundary initialization. Workspace and per-project boundary checks passed; the workspace JSON report recorded `success: true`, no violations, and no errors. Registry smoke testing on the baseline does not claim a second full three-version registry test run.

## Release tag and GitHub Release

The annotated `v0.1.0` tag was pushed on 2026-10-17 and points to main commit [`ac01c48`](https://github.com/hao0731/hao-nx-toolkit/commit/ac01c487981463d0a94aaf1c0da69a2441697019), after the publication-status PR was squash-merged. The public, non-prerelease [GitHub Release](https://github.com/hao0731/hao-nx-toolkit/releases/tag/v0.1.0) was published the same day (Asia/Taipei). Its two `.tgz` assets and `SHA256SUMS` were verified byte-identical to the audited artifacts from build commit `615a781`. Only documentation changed between that build commit and the tag target; npm packages were not republished.

[Main CI](https://github.com/hao0731/hao-nx-toolkit/actions/runs/39019741738) passed for the tagged commit, including the Nx 23.2.0, 23.2.1, and 23.3.0 compatibility jobs. Tag publication and GitHub Release creation are complete; no further push, tag movement, or release creation is required for `0.1.0`.

## Registry consumer smoke test

Use a disposable directory outside this repository after both versions are visible. This complements the existing packed-package E2E tests by installing the actual registry versions:

```bash
mkdir hao-nx-toolkit-0.1.0-smoke
cd hao-nx-toolkit-0.1.0-smoke
npm init -y
cat > nx.json <<'JSON'
{
  "$schema": "./node_modules/nx/schemas/nx-schema.json",
  "analytics": false,
  "neverConnectToCloud": true
}
JSON
npm install --save-dev --registry=https://registry.npmjs.org/ nx@23.2.0 @hao-nx-toolkit/golang@0.1.0 @hao-nx-toolkit/project-boundary@0.1.0
npx nx g @hao-nx-toolkit/golang:model --name=user --directory=internal/models
npx nx g @hao-nx-toolkit/project-boundary:init
npx nx show projects
```

The explicit `nx.json` establishes the disposable directory as an Nx workspace before either generator runs. Inspect `internal/models/user.go`. Initialization prints the root workspace boundary command; run that command with `--output-style=static` and confirm it succeeds. The initial empty ruleset permits a workspace without project-to-project dependencies. For a consumer with dependencies, configure the rules described in the [boundary README](../packages/project-boundary/README.md) before checking. Delete the disposable workspace after verification.

For inline boundary task diagnostics, pass `--output-style=static` before the executor's `--` separator, for example `npx nx run hao-nx-toolkit-0.1.0-smoke:check-boundaries-all --output-style=static -- --outputFile=reports/boundaries.json` (use the root name printed by initialization). Nx 23.3.0 can otherwise summarize noninteractive failures with a log-file reference. The exit status and JSON report retain their meaning in either output mode.

</details>

## Recover a partial publication

For the current six-package group, verify registry integrity and tags for each prepared tarball first. Retry only a confirmed missing version using its original verified tarball. If a published file differs, stop and plan a corrective release. Never replace the archived files during recovery.

<details>
<summary>Historical two-package recovery</summary>

The following commands document the earlier two-package workflow. Both `0.1.0` packages are already published and verified.

A release can publish one package successfully and fail on the other. Keep the prepared release commit, tag, package versions, and validated artifacts. Check the exact versions on npm using the `npm view` commands above; distinguish an actual missing version from an authentication, network, or registry error.

Fix the publishing permission, authentication, or network problem and retry the **publish phase only**, without `--first-release`:

```bash
pnpm nx release publish --access public --dry-run
pnpm nx release publish --access public
```

Nx 23.2.0 checks the registry during a real publish retry: it skips a version already published under the requested tag, or restores the tag if that version exists under another tag, and publishes missing versions. The dry run previews packages without making that registry existence check. Review the real retry output and recheck both registry versions and smoke tests. Do not rerun `nx release 0.1.0`, bump versions, delete release tags, or unpublish the successful package as a retry strategy. npm versions are immutable; if a published artifact itself is wrong, stop and plan a corrective release with a new shared version.

</details>

## Future automated releases

After the first release, consider [npm Trusted Publishing with OIDC](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions. Configure a trusted publisher separately for each package, restricted to the intended repository, workflow filename, and any environment. Use a supported GitHub-hosted runner, npm 11.5.1 or later and Node 22.14.0 or later, with `id-token: write`. Check whether the publisher allows direct publication or requires staged publication when choosing the workflow's publish command. Keep the full validation and package inspection before publication. This repository does not add an automatic publishing workflow as part of `0.1.0` preparation.

Subsequent releases normally omit `--first-release`; always preview the release, inspect the changelog and packages, and publish the already prepared versions.
