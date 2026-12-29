# AsyncAPI JSON report contract

Consume reports from `breaking` and `check-deletions` with `--format=json` and
`--reportFile='reports/{protocol}/{projectName}.json'`. Read the report even
when Nx exits unsuccessfully.

| Fields                                                                                             | Meaning                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`, `project`                                                                              | Protocol and Nx project that produced the report. A governance finding can include the affected contract's own `project`.                                                                                                                                              |
| `baseline.kind`, `baseline.identifier`, `baseline.entry`, `revision`                               | Input mode and identity. A Git identifier is the resolved commit and the entry, where applicable, is its tracked contract path. An artifact identifier names the saved bundle. The revision identifies the current comparison input.                                   |
| `engine.name`, `engine.version`, `toolVersions`                                                    | Native engine and resolved tool versions. Version fields describe the active tools. An unavailable version can be null.                                                                                                                                                |
| `status`                                                                                           | Comparison result. `pass`, `breaking`, `review-required`, `error` or `skipped-new`. Proven breaks take precedence over reviews when both are present.                                                                                                                  |
| `decision`, `success`                                                                              | Effective policy outcome. `pass` and `warn` succeed. `fail` fails the Nx task. A sender type break under warning policy can report `status=breaking`, `decision=warn` and `success=true`.                                                                              |
| `policy`, `policyOrigin`, `projectPolicies`                                                        | Effective policy and its source. Historical provenance gives the commit, project where applicable, and each field's origin. Governance reports include per-contract provenance for verified renames.                                                                   |
| `findings[].classification`, `classificationSource`, `action`, `severity`                          | Reconciled class and origin, policy outcome and display severity. A content review has `classification=unclassified` and `severity=review-required`. Governance findings can use `classification=review-required` and block independently. An input error still fails. |
| `findings[].ruleId`, `operation`, `messageName`, `direction`, `schemaPath`, `location`, `analyzer` | Toolkit rule and affected use where available. `schemaPath` is relative to the schema, with an empty string at its root. `location` locates the effective finding. `analyzer` identifies the selected analyzer by name and version, plus dialect where known.          |
| `findings[].nativeClassification`, `nativeAction`, `path`, `before`, `after`, `nativeEdits`        | Original native classification, add/remove/edit action, JSON Pointer and available values. `nativeEdits` retains the individual edits that contribute evidence for one finding. If there is no native edit, the native-specific fields can be absent.                  |
| `shadow`                                                                                           | Opt-in advisory observations containing proposed and active decisions with original native evidence, where available. A shadow observation has no effect on active findings, policy or success.                                                                        |

For supported schema breaks, `changedConstraint` shows the old and new
values and `counterexample` can illustrate the incompatibility. If present,
`counterexampleReason` explains why an example could not be validated.
[Read the example in the reported direction](../asyncapi-examples.md).
Use `decision` and `success` even when no example is available.

New fields can be added. Some fields are specific to a baseline kind, a
finding, or a selected feature. Consumers can ignore unknown fields. Use
`ruleId` and structured paths to match a finding. Human-readable text,
ordering, counts, and which alias is chosen as the primary native path can
change. A single effective finding can carry several original native edits.
Neither a new compatible verdict nor a new review changes the meanings of
`classification`, `status`, `decision` or `success`.

Toolkit rule IDs are stable for the documented rule meaning. The
[field coverage matrix](./coverage/3.0.0.md) lists toolkit IDs and upstream
path coverage. When a rule is replaced or its classification behavior
changes, read the [upgrade notes](./upgrade.md) for the mapping and preview
procedure. Native paths, classifications and action names come from
`@asyncapi/diff` and depend on its version and configured rule patterns.
They do not name a toolkit rule.

Common rules outside the field matrix include `contract-removed` for a
missing managed project at `/projects/{name}`, `inventory-scope-changed`
for a changed scan boundary, and `lint-policy-changed` for a change
to a ruleset or tracked extension. These findings block the task.

With [warning-only lint review](../asyncapi-governance.md#warn-when-a-lint-policy-cannot-be-verified),
`lint-policy-unverifiable` keeps `classification=review-required` and
`severity=review-required` at `/projects/{name}/ruleset`, with `action=warn`.
On its own it gives `status=review-required`, `decision=warn` and
`success=true`. Another finding with `action=fail` still fails the task.
A missing or invalid required local file is an input error.

`parser-schema-id-renumbered` records a compatible parser annotation
edit. An input or execution failure is reported as `comparison-error`.

The [versioned report fixtures](../../e2e/asyncapi-e2e/src/compatibility/v0.7.0/README.md)
capture published v0.7.0 output. Use them to check how your report reader handles older
results that omit the new evidence fields.
