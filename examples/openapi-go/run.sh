#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  printf 'Usage: sh %s CORE_TARBALL GO_TARBALL\n' "$0" >&2
  exit 2
fi
demo=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
. "$demo/../create-workspace.sh"
pnpm nx g @hao-nx-toolkit/openapi-go:init --skipFormat --no-interactive
mkdir -p contracts/openapi/auth apps/auth-service apps/sidecar
cp "$demo/auth-api.yaml" contracts/openapi/auth/openapi.yaml
cp "$demo/go.mod" "$demo/go.sum" .
pnpm nx g @hao-nx-toolkit/openapi:adopt --name=auth-api \
  --directory=contracts/openapi/auth --entry=openapi.yaml --no-interactive

for project in auth-service sidecar; do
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
cp "$demo/auth-service/main.go" apps/auth-service/main.go
cp "$demo/sidecar/main.go" apps/sidecar/main.go
cp "$demo/sidecar/roundtrip_test.go" apps/sidecar/roundtrip_test.go

pnpm nx g @hao-nx-toolkit/openapi-go:server --contract=auth-api --name=auth-server \
  --package=authserver --consumer=auth-service --generatedMode=ephemeral --no-interactive
pnpm nx g @hao-nx-toolkit/openapi-go:client --contract=auth-api --name=auth-client \
  --package=authclient --consumer=sidecar --generatedMode=ephemeral --no-interactive
pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=sidecar \
  --generated=auth-server --targets=test --no-interactive
pnpm nx build auth-service --output-style=static
pnpm nx test sidecar --output-style=static
