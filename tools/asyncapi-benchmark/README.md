# AsyncAPI compatibility benchmark

This benchmark exercises installed versions of the Nx AsyncAPI plugin on a fixed AsyncAPI 3.0 corpus. It records the plugin's supported CLI behavior, including compatibility verdicts that require review, and checks a subset of compatible results against an independent validator.

## Run and compare

Use Node 24, npm, Git, and pnpm for building archives from this repository. The runner installs each measured archive or pinned npm release in a temporary workspace. It also installs the fixture's pinned validation dependencies in a separate dependency tree so that the validator does not affect the plugin's resolution.

```sh
mkdir -p tmp/asyncapi-benchmark
pnpm nx run asyncapi:build
pnpm --dir packages/asyncapi pack --out ../../tmp/asyncapi-benchmark/plugin.tgz

node tools/asyncapi-benchmark/cli.mjs run \
  --package @hao-nx-toolkit/asyncapi@0.7.0 --revision v0.7.0 --repeat 2 \
  > tmp/asyncapi-benchmark/baseline.json
node tools/asyncapi-benchmark/cli.mjs run \
  --package tmp/asyncapi-benchmark/plugin.tgz --revision "$(git rev-parse HEAD)" --repeat 2 \
  > tmp/asyncapi-benchmark/current.json
node tools/asyncapi-benchmark/cli.mjs compare \
  tmp/asyncapi-benchmark/baseline.json tmp/asyncapi-benchmark/current.json \
  > tmp/asyncapi-benchmark/delta.json
```

Use the full commit SHA for a clean archive. Provide an explicit label for a locally modified archive. `--nx-version` can pin an alternate supported Nx version. `--case shared-enum` runs a smoke test of a single corpus entry. A filtered run has its own fingerprint and cannot be compared to a full run. Use `--repeat 2` to evaluate classification and policy determinism. An ordinary `run` or `compare` emits a report even when quality targets fail. Errors setting up the installed workspace or running a comparison exit unsuccessfully.

The benchmark describes numeric results for this corpus. Its fixture mix does not estimate the prevalence of changes in live traffic.

## Corpus and interpretation

- Each synthetic edit has manually adjudicated `send` and `receive` expectations and an independent rationale in [corpus.mjs](./corpus.mjs). Common cases cover type changes, shared references, required sets, bounds, string length, uniqueness and equivalent rewrites. Extended cases cover combined constraints, branching, headers, formats and message selection. The unsupported overlapping composition, regular expression and conditional changes deliberately expect review.
- The Kraken and Gemini fixtures reproduce published API descriptions for a fixed reply route change and an equivalent description edit. The before documents are vendored from the [AsyncAPI specification snapshot](https://github.com/asyncapi/spec/tree/d78dcea70c9b094a3df72f9a4e811828cec778cc/examples) under [Apache-2.0](./fixtures/LICENSE) and formatted for the repository. The [Kraken snapshot](./fixtures/kraken-websocket.yml) and [Gemini snapshot](./fixtures/gemini-websocket.yml) are altered only in memory by [external-cases.mjs](./external-cases.mjs). The benchmark does not query the live APIs.
- Each edit runs against one isolated Git commit, the saved bundle of that baseline and a verified rename through `check-deletions`. Cases are isolated by channel and operation within the synthetic document. Component aliases are attributed to their selected use. Observations with no attributable finding record that fact explicitly. Target-level results retain inventory and unattributed findings separately.
- The denominator is **case × input mode**. For example, 58 case IDs across three modes give 174 observations. Report both the case ID and the mode when discussing an individual outcome. A target containing several changes can fail even when a particular case would pass under the same policy. `policyDecision` on a row is its attributable finding outcome. `details` captures the actual task outcome and provenance for each comparison.
- Native, semantic and effective verdicts are separate. A semantic verdict can come from a shadow preview or an active analyzer's reported evidence. `unavailableCapabilities` identifies historical gaps. A missing semantic verdict is `null`, and an unattributed edit is preserved for inspection. Any case that passes without an attributable finding is excluded from automatic decisions. Such a pass still counts as unsafe if the corpus expects a break. A blocked review counts as review and contributes no confirmed break.
- Each run records plugin, Nx, Node, Git, npm, validator and tool versions, policy settings, baseline identities and the fingerprint of both documents and expectations. `compare` rejects different corpus inputs or case sets. It reports changed case IDs, effective changes, regressions and target-level inventory or policy differences. `baselineParity` flags differing effective classifications for equivalent baseline content.

Inspect cohort, direction, cohort-by-direction and mode metrics using `score <report.json>` or the embedded `metrics` field. The quality targets are zero known breaks classified as compatible, zero unresolved cases passed under default enforcement, fewer than 2% known compatible cases flagged breaking, at least 95% common and 85% overall automatic decisions, matching supported expectations and reproducible results. Read denominators, unresolved cohorts, unsupported capabilities and any blocking unattributed findings alongside those targets. Candidate improvements must not remove difficult observations from the fixed corpus.

## Independent sample checks

The runner generates deterministic candidate values for both comparison directions using constraint boundaries, literals, object shapes, and array sizes. Ajv 8.17.1 evaluates each supported source and target independently. An input that passes the source and fails the target disproves a compatible verdict. Finite samples cannot establish containment, including when the generator finds no source-valid examples. External fixture payloads, formats and unresolved payload references outside this validation subset are reported as such.

Each failing generated check embeds a `reproduction` object with the exact data, direction and both schemas. To replay a specific result, extract it and pass it to the CLI.

```sh
jq '.generatedChecks[] | select(.id == "native-selection-disagreement-send"
  and .mode == "git" and .outcome == "counterexample") | .reproduction' \
  tmp/asyncapi-benchmark/baseline.json > tmp/asyncapi-benchmark/witness.json
node tools/asyncapi-benchmark/cli.mjs replay tmp/asyncapi-benchmark/witness.json
```

`sourceValid: true`, `targetValid: false`, and `disprovesCompatibility: true` confirm the discrepancy.

## Published-version reference run

The following results use corpus `asyncapi-v3-compatibility-1` with fingerprint `40e1295d197e8a527890bff9143310fae9d08b85587259e84dd108d155a2a39e`. Both runs used Nx 24.0.0, Node 24.14.1, npm 11.11.0, parser 3.6.6, bundler 1.1.1, diff 0.6.1 and Ajv 8.17.1. The 58 case IDs yield 174 observations.

| Outcome                                  |    v0.6.0 |    v0.7.0 |
| ---------------------------------------- | --------: | --------: |
| Automatic decisions                      |   3 / 174 |  57 / 174 |
| Common automatic decisions               |    0 / 84 |   48 / 84 |
| Confirmed breaks                         |    3 / 66 |   27 / 66 |
| Review                                   | 171 / 174 | 117 / 174 |
| Incorrect passes on known breaks         |    0 / 66 |    3 / 66 |
| False alarms on known compatible changes |    0 / 90 |    0 / 90 |

Both versions agreed across the three baseline modes. Repeating v0.7.0 produced identical classifications and policy decisions. Neither version provided shadow evidence. v0.6.0 also lacked a payload analyzer, and it made no compatible claims for the independent validator to sample. In v0.7.0, the isolated sender selection expansion is an incorrect pass in each mode. Replaying integer `0` validates against the expanded selection and fails against the baseline object schema. The audit also captures an independent `{}` witness for an incompatible added receive header requirement. That case remains blocked for review because of other findings, which is why its semantic witness does not count as an incorrect pass.

## 0.8.0 candidate results

These results use the local `@hao-nx-toolkit/asyncapi@0.8.0` archive with
SHA-256 `237713031d7a3acac4c665bc14af358c8d11217d857e4b03ccd5b3c10bae2e6f`.
The corpus fingerprint and three baseline modes match the published
reference run. The candidate used Nx 24.0.0, Node.js 24.14.1, npm 11.11.0,
Git 2.50.1 (Apple Git-155) and Spectral 6.17.1.

| Cohort or direction | Confirmed breaks | False alarms | Incorrect passes | Automatic decisions |           Reviews |
| ------------------- | ---------------: | -----------: | ---------------: | ------------------: | ----------------: |
| Common send         |          18 / 18 |       0 / 24 |           0 / 18 |      42 / 42 (100%) |       0 / 42 (0%) |
| Common receive      |          21 / 21 |       0 / 21 |           0 / 21 |      42 / 42 (100%) |       0 / 42 (0%) |
| Extended send       |          15 / 15 |       0 / 24 |           0 / 15 |    39 / 48 (81.25%) |   9 / 48 (18.75%) |
| Extended receive    |          12 / 12 |       0 / 21 |           0 / 12 |    33 / 42 (78.57%) |   9 / 42 (21.43%) |
| Common total        |          39 / 39 |       0 / 45 |           0 / 39 |      84 / 84 (100%) |       0 / 84 (0%) |
| Extended total      |          27 / 27 |       0 / 45 |           0 / 27 |       72 / 90 (80%) |     18 / 90 (20%) |
| Send total          |          33 / 33 |       0 / 48 |           0 / 33 |       81 / 90 (90%) |      9 / 90 (10%) |
| Receive total       |          33 / 33 |       0 / 42 |           0 / 33 |    75 / 84 (89.29%) |   9 / 84 (10.71%) |
| Full corpus         |          66 / 66 |       0 / 90 |           0 / 66 |  156 / 174 (89.66%) | 18 / 174 (10.34%) |

All 90 known compatible observations were classified compatible. The 18
unresolved observations stayed in review and blocked under default enforcement.
Both runs agreed on classifications and policy outcomes. Equivalent Git,
saved-bundle and verified-rename inputs produced no discrepancies in content
classification. The common and overall automatic decision rates exceed
their 95% and 85% thresholds, respectively.

Compared with published v0.7.0, 34 case IDs changed effective verdict, with
zero regressions. For example, `native-selection-disagreement-send` now
reports a confirmed break and `gemini-description` now passes. Use the
`changedEffectiveCaseIds` and `regressionCaseIds` arrays from `compare` for
the complete delta. The generated checks found no counterexample in 87
compatible observations. Three compatible observations were outside the
independent validator's subset. These results apply to the fixed corpus.
The samples do not prove containment and the fixture mix does not estimate
live-project review rates.
