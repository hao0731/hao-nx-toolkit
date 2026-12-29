# Upgrade AsyncAPI compatibility checks

Keep the same baseline commit and policy settings while assessing a plugin
upgrade. For a saved bundle, keep the same artifact. Review changed rule
outcomes before making them enforce CI.

## Compare outcomes on a fixed baseline

```sh
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json --shadow=true
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json --payloadAnalyzer=none --shadow=true
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --format=json --shadow=true
```

The first command shows the active reconciled result. The second adds the
built-in analyzer's independent proposal, including native disagreements and
missing native evidence. The third uses native-only classification for active
content findings while still showing the proposal. The last previews a
verified rename. Use the same current rule files throughout. Shadow mode
preserves active policy outcomes and input failures remain blocking.

Findings use the explicit native override first when it covers the changed
path and use. On other paths, a proven semantic break blocks by default.
An unresolved material change goes to review unless native analysis already
determines a break. A native break with a proven compatible semantic verdict
goes to review. The configured policy determines pass, warn or fail for the
effective finding. See the
[decision table and override scoping examples](../../packages/asyncapi/README.md#message-and-operation-compatibility).

## Trace policy on a verified rename

```sh
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --policy.source=baseline --format=json \
  --reportFile='reports/{protocol}/{projectName}.json'
```

Suppose `orders` enforced compatibility at `$NX_BASE` and the current
`renamed-orders` project uses warning mode. With the verified mapping
`orders: renamed-orders`, the report's `baseline.identifier` is the resolved
commit. The `projectPolicies` entry for `renamed-orders` shows the effective
baseline policy and `policyOrigin.project=orders`. `policyOrigin.fields`
records where each historical field was set. A breaking change still fails
under that historical enforcement policy.

The historical selector pins `mode` and `unclassified`. Use current policy
with artifact baselines. The job still runs the installed analyzer, parser,
bundler and diff engine and applies current effective native rules.
Git comparisons check changes to the analyzer selection and tracked rule
settings separately. Use pinned tools and retain the historical plugin
version if you need exact replay of its decisions. See
[compatibility settings review](../asyncapi-governance.md).

## Changes since v0.7.0

| Change                                                         | v0.7.0                                                                           | Current toolkit behavior and rule                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared sender payload changes from string to integer           | Breaking with `payload-type-changed`.                                            | Same ID and classification. The report still carries native edit evidence. `analyzer.dialect` can now identify the schema dialect.                                                                                                                         |
| Sender expands a selected message set                          | A native non-breaking or missing edit could let an incompatible expansion pass.  | `operation-message-selection` reports a break for a distinguishable added variant. Compare explicit and implicit selections in shadow mode.                                                                                                                |
| Matched receive schema gains a tighter bound                   | Native classification or unresolved review could hide the directional verdict.   | `payload-numeric-constraint-changed` reports a proven restriction, for example maximum 20 to 10. If a changed unsupported predicate blocks proof, the finding still requires review.                                                                       |
| A string pattern is added at a matched use                     | Unclassified native review could appear at both the channel and operation alias. | `payload-keyword-unsupported` records one unresolved review with both native edits in `nativeEdits` when their attribution is proven. The prior native findings had no toolkit ID to replace.                                                              |
| A reply or its wire contract changes                           | Native paths alone did not explain the reply's reverse direction.                | `operation-reply-removed`, `reply-channel-address-changed` and `reply-route-unresolved` cover the promised reply and its route. Reply schema findings use the existing schema rule IDs and locate the payload or headers under `/operations/{name}/reply`. |
| Analyzer selection or effective native override changes in Git | Content results could change with the rule settings.                             | `payload-analyzer-changed` and `override-rule-changed` require separate review of persisted settings. Native-only mode does not disable this check.                                                                                                        |

For the unchanged sender type-break case and historical rename policy, see
the [JSON contract and archived examples](./report-contract.md). The
[compatibility benchmark](../../tools/asyncapi-benchmark/README.md) records
observed verdict and policy changes on the fixed corpus.
