# OpenAPI Go changelog

## 0.9.0 (2026-12-30)

- Upgrade with `@hao-nx-toolkit/openapi@0.9.0`. The adapter requires Core `^0.9.0`. Existing generation settings still apply.

## 0.8.0 (2026-12-29)

- Upgrade alongside `@hao-nx-toolkit/openapi@0.8.0`. The Core peer range is now `^0.8.0`. Existing generation settings still apply.

## 0.7.0 (2026-12-28)

- Upgrade alongside `@hao-nx-toolkit/openapi@0.7.0`. The Core peer range is now `^0.7.0`. Existing generation settings still apply.

## 0.6.0 (2026-12-27)

- Upgrade alongside `@hao-nx-toolkit/openapi@0.6.0`. The OpenAPI peer range is now `^0.6.0`. Existing generation settings still apply.

## 0.5.0 (2026-12-23)

- Generate from the original contract entry with workspace-local references and native import mappings.
- Scaffold Echo v5 servers with strict or non-strict handlers.
- Report graph diagnostics and check output ownership before generation or cache restoration.

## 0.4.0 (2026-12-22)

- Generate Go HTTP servers, clients, and standalone models from Core contract bundles.
- Connect generated packages to consumer builds and tests with Nx caching.
- Check committed output for drift and support generation on demand in ephemeral mode.
