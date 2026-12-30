# OpenAPI changelog

## 0.9.0 (2026-12-30)

- If you use OpenAPI Go, upgrade both packages together. The 0.9.0 adapter requires Core `^0.9.0`. Existing contract settings still apply.

## 0.8.0 (2026-12-29)

- If you use the Go adapter, upgrade both packages together. The 0.8.0 adapter requires OpenAPI Core `^0.8.0`. Existing contract settings still apply.

## 0.7.0 (2026-12-28)

- Use `policy.source=baseline` to apply the comparison commit's mode to breaking checks, including verified renames. Reports include policy provenance. The default remains `current`.

## 0.6.0 (2026-12-27)

- Use `severityLevels` to configure oasdiff rules and `failOn` to select the threshold. Set `policy.mode` to `warn` to keep findings without blocking the task.
- Read `decision` and `success` to distinguish a warning from a failed comparison.

## 0.5.0 (2026-12-23)

- Report recoverable contract diagnostics and run a workspace-wide graph check.
- Protect bundle inputs and outputs before Nx restores cached files.

## 0.4.0 (2026-12-22)

- Add Nx contract generators and Redocly lint and bundle targets.
- Add Git and artifact compatibility checks, reports, and contract deletion governance.
- Publish typed contract and bundle helpers through the `./devkit` entry.
