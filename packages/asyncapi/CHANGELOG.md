# Changelog

## 0.5.0 (2026-12-23)

- Accept template output names with multiple dots, including `events.v1.gen.go`.
- Report recoverable graph errors and protect inputs and bundle outputs across plugin registrations.

## 0.4.0 (2026-12-22)

- Create or adopt AsyncAPI 3.0.0 contracts and infer validation, lint, and bundle targets.
- Generate Go and Java models and run local templates from a contract bundle.
- Connect consumer targets, compare compatibility and deletions, and check committed generation drift.
