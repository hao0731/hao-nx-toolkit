# Upgrade AsyncAPI compatibility checks

## From 0.8.0 to 0.9.0

Keep the default `builtin` analyzer and your existing schema identifiers.
A type change previously left for review can now be a confirmed break,
including when another field requires a nonempty array. If you allow
unclassified changes but enforce confirmed breaks, rerun CI before merging.
The [0.9.0 guide](../releases/0.9.0.md) shows the affected payload, how to
read the result and when to allow a lint review to warn.

When comparing versions, save the report from 0.8.0 before upgrading and
rerun the same comparison with 0.9.0. Shadow mode shows the installed
analyzer's proposal. It cannot recreate a previous version's output.

## From 0.7.0 to 0.8.0

Version 0.8.0 expanded `builtin` checks to more message and operation
changes. See the [0.8.0 upgrade guide](../releases/0.8.0.md) and the
[rule changes](#changes-since-v070) below.

## Compare outcomes on a fixed baseline

Use a contract that exists at both revisions. Replace `order-events` with
its project name. Fetch your baseline first. Run these commands separately
because a comparison can exit unsuccessfully.

```sh
export NX_BASE="$(git rev-parse origin/main)"
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json
pnpm nx run order-events:breaking --against="$NX_BASE" --format=json --shadow=true
```

Check `status`, `decision` and `success` in both reports. Enabling shadow
mode preserves these values. Compare `shadow[].active` with
`shadow[].proposed` to see where the analyzer disagrees with the active
decision. An empty `native` list means the engine emitted no matching edit.

An explicit override takes precedence for the path and use it covers.
Other changes still count. An unresolved material change requires review
unless the native diff already reports a break. A native break with a
proven compatible semantic verdict also requires review. See the
[decision table](../../packages/asyncapi/README.md#message-and-operation-compatibility).

## Compare content with a saved bundle

To see how native classifications differ from the built-in results,
save a self-contained bundle **before** editing the contract. For the
[quickstart project](../../packages/asyncapi/README.md#create-your-first-event-contract)
with the default output directory, run the following once.

```sh
pnpm nx run order-events:bundle
mkdir -p artifacts
cp dist/contracts/asyncapi/order-events/asyncapi.yaml artifacts/order-events.yaml
```

Now edit the contract and run each comparison separately. If you already
have a saved bundle, substitute its workspace-relative path below.

```sh
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --policy.source=current --payloadAnalyzer=none --shadow=true --format=json
pnpm nx run order-events:breaking --baselineFile=artifacts/order-events.yaml --policy.source=current --payloadAnalyzer=builtin --shadow=true --format=json
```

The first command applies the native classifications to content. The second
reconciles the native and semantic evidence. Both show the built-in proposal.
With a Git baseline, even a command-line change to the active analyzer can
produce a separate blocking `payload-analyzer-changed` finding.

## Trace policy on a verified rename

If you enabled governance and declared a rename, run the inventory check
against the same Git commit. This target previews content only for verified renames.

```sh
pnpm nx run asyncapi-governance:check-deletions --against="$NX_BASE" --policy.source=baseline --shadow=true --format=json \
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

| Change                                                         | v0.7.0                                                                           | 0.8.0 behavior and rule                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared sender payload changes from string to integer           | Breaking with `payload-type-changed`.                                            | Same ID and classification. The report still carries native edit evidence. `analyzer.dialect` can now identify the schema dialect.                                                                                                                         |
| Sender expands a selected message set                          | A native non-breaking or missing edit could let an incompatible expansion pass.  | `operation-message-selection` reports a break for a distinguishable added variant. Compare explicit and implicit selections in shadow mode.                                                                                                                |
| Matched receive schema gains a tighter bound                   | Native classification or unresolved review could hide the directional verdict.   | `payload-numeric-constraint-changed` reports a proven restriction, for example maximum 20 to 10. If a changed unsupported predicate blocks proof, the finding still requires review.                                                                       |
| A string pattern is added at a matched use                     | Unclassified native review could appear at both the channel and operation alias. | `payload-keyword-unsupported` records one unresolved review with both native edits in `nativeEdits` when their attribution is proven. The prior native findings had no toolkit ID to replace.                                                              |
| A reply or its wire contract changes                           | Native paths alone did not explain the reply's reverse direction.                | `operation-reply-removed`, `reply-channel-address-changed` and `reply-route-unresolved` cover the promised reply and its route. Reply schema findings use the existing schema rule IDs and locate the payload or headers under `/operations/{name}/reply`. |
| Analyzer selection or effective native override changes in Git | Content results could change with the rule settings.                             | `payload-analyzer-changed` and `override-rule-changed` require separate review of analyzer selection and tracked override rules. Native-only mode does not disable this check.                                                                             |

For the unchanged sender type-break case and historical rename policy, see
the [JSON contract and archived examples](./report-contract.md).
