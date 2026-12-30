# Changelog

## 0.9.0 (2026-12-30)

- Keep required `$id` values in your schemas. Type changes can still be identified when references are unaffected or an adjacent required array can be populated.
- Both Git checks accept `options.breaking.governance.lintPolicyUnverifiable: "warn"` in the current workspace plugin registration. The default is `fail`. Changes to tracked lint rules still block CI.

## 0.8.0 (2026-12-29)

- Check messages and headers per operation, including replies in the opposite direction. Detect changes to channel addresses, encodings, correlation IDs, Kafka keys and AMQP destinations.
- Compare supported schema constraints and compositions. Reports retain native edits and include validated counterexamples for supported breaks. Unresolved changes can require review.
- Use `--shadow=true` to compare active decisions with the built-in analyzer’s proposals. The preview preserves the task outcome.
- Git comparisons require separate review of changes to the active analyzer and tracked override rules, even when content changes only warn.

## 0.7.0 (2026-12-28)

- The default `builtin` analyzer classifies supported payload edits by `send` or `receive`. Reports preserve native evidence. Set `payloadAnalyzer=none` for 0.6.0 classifications.
- Overrides on referenced paths apply to uses that reach them in both revisions.
- Use `policy.source=baseline` to read `mode` and `unclassified` from the comparison commit, including for verified renames. The default remains `current`.

## 0.6.0 (2026-12-27)

- Rerun `pnpm nx g @hao-nx-toolkit/asyncapi:init` after upgrading to install the official `@asyncapi/diff@0.6.1` comparison engine.
- Check native classifications, edit kinds and paths in reports. These replace the previous comparator's rule IDs. Unclassified changes fail by default.
- Set `overrideFile` to adjust classifications and `policy.mode` and `policy.unclassified` to control the task outcome.

## 0.5.0 (2026-12-23)

- Accept template output names with multiple dots, including `events.v1.gen.go`.
- Report recoverable graph errors and protect inputs and bundle outputs across plugin registrations.

## 0.4.0 (2026-12-22)

- Create or adopt AsyncAPI 3.0.0 contracts and infer validation, lint, and bundle targets.
- Generate Go and Java models and run local templates from a contract bundle.
- Connect consumer targets, compare compatibility and deletions, and check committed generation drift.
