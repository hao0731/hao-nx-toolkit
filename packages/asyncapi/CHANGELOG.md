# Changelog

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
