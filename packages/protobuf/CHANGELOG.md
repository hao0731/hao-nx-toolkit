# Changelog

## 0.9.0 (2026-12-30)

- Keep your current Buf configuration, generation settings and compatibility policy. No migration is required.

## 0.8.0 (2026-12-29)

- Existing Buf rules, generation settings and breaking policies continue to work without changes.

## 0.7.0 (2026-12-28)

- Use `policy.source=baseline` to apply the comparison commit's mode to breaking checks and verified rename comparisons. Reports include policy provenance. Use the default `current` with standalone Buf images.

## 0.6.0 (2026-12-27)

- Keep choosing rules in `buf.yaml`. Set `policy.mode` to `warn` for contracts where Buf findings should be advisory, including comparisons of declared renames.
- Read `decision` and `success` to distinguish warnings from failures. Inventory and configuration reviews still block the task.

## 0.5.0 (2026-12-23)

- Generate through Docker Buildx with a local export, optional tool files and no host bind mounts.
- Report malformed output declarations on their owners and retain known dependencies when generation is blocked.

## 0.4.0 (2026-12-22)

- Create or adopt single-module Buf v2 contracts and check proto3 sources.
- Generate Go and Java gRPC stubs or run custom local Buf generation from a binary image.
- Connect consumer targets, check native compatibility and contract deletion, and verify committed generation drift.
