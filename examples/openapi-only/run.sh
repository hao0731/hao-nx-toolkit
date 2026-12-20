#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: sh %s CORE_TARBALL\n' "$0" >&2
  exit 2
fi
demo=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
. "$demo/../create-workspace.sh"
pnpm nx g @hao-nx-toolkit/openapi:contract --name=shipping-api --layout=modular --no-interactive
pnpm nx run shipping-api:bundle --output-style=static

# Treat this bundle as an immutable release artifact for the example.
mkdir artifacts
cp dist/contracts/shipping-api/openapi.yaml artifacts/shipping-api-v1.yaml
pnpm nx run shipping-api:breaking --baselineFile=artifacts/shipping-api-v1.yaml \
  --format=json --reportFile=dist/reports/shipping-api.json --output-style=static
node -e 'const report = require("./dist/reports/shipping-api.json"); if (report.result !== "pass") process.exit(1)'
