# OpenAPI changelog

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
