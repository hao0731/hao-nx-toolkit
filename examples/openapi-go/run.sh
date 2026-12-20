#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  printf 'Usage: sh %s CORE_TARBALL GO_TARBALL\n' "$0" >&2
  exit 2
fi
demo=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
. "$demo/../create-workspace.sh"
pnpm nx g @hao-nx-toolkit/openapi-go:init --skipFormat --no-interactive
mkdir -p contracts/openapi/shipping apps/shipping-service apps/storefront
cp "$demo/shipping-api.yaml" contracts/openapi/shipping/openapi.yaml
cp "$demo/go.mod" "$demo/go.sum" .
pnpm nx g @hao-nx-toolkit/openapi:adopt --name=shipping-api \
  --directory=contracts/openapi/shipping --entry=openapi.yaml --no-interactive

for project in shipping-service storefront; do
  cat > "apps/$project/project.json" <<PROJECT
{
  "name": "$project",
  "targets": {
    "build": { "command": "go build -o dist/$project ./apps/$project" },
    "test": { "command": "go test ./apps/$project" }
  }
}
PROJECT
done
cp "$demo/shipping-service/main.go" apps/shipping-service/main.go
cp "$demo/storefront/main.go" apps/storefront/main.go
cp "$demo/storefront/roundtrip_test.go" apps/storefront/roundtrip_test.go

pnpm nx g @hao-nx-toolkit/openapi-go:server --contract=shipping-api --name=shipping-server \
  --package=shippingserver --consumer=shipping-service --generatedMode=ephemeral --no-interactive
pnpm nx g @hao-nx-toolkit/openapi-go:client --contract=shipping-api --name=shipping-client \
  --package=shippingclient --consumer=storefront --generatedMode=ephemeral --no-interactive
pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=storefront \
  --generated=shipping-server --targets=test --no-interactive
pnpm nx build shipping-service --output-style=static
pnpm nx test storefront --output-style=static
