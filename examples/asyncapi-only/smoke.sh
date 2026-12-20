#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 /absolute/path/to/hao-nx-toolkit-asyncapi.tgz" >&2
  exit 2
fi
case "$1" in
  /*) ;;
  *) echo "Use an absolute tarball path." >&2; exit 2 ;;
esac
work="$(mktemp -d "${TMPDIR:-/tmp}/asyncapi-only.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
cp "$1" "$work/asyncapi.tgz"
cd "$work"

cat > package.json <<'JSON'
{
  "name": "asyncapi-only",
  "private": true,
  "devDependencies": {
    "nx": "24.0.0",
    "@hao-nx-toolkit/asyncapi": "file:asyncapi.tgz"
  }
}
JSON
printf '{"analytics":false,"neverConnectToCloud":true}\n' > nx.json
npm install --no-audit --no-fund
export NX_DAEMON=false
export NX_NO_CLOUD=true
nx_command=(npm exec -- nx)
g() {
  "${nx_command[@]}" generate "@hao-nx-toolkit/asyncapi:$1" "${@:2}" --no-interactive
}
g init --models --skipFormat
g contract --name=shipping-events --layout=modular
g models --contract=shipping-events --name=shipping-go --language=go --package=events --generatedMode=ephemeral
mkdir consumer
cat > consumer/project.json <<'JSON'
{
  "name": "shipping-consumer",
  "targets": {
    "build": { "command": "go build ./consumer" },
    "test": { "command": "go test ./consumer" }
  }
}
JSON
cat > go.mod <<'GO'
module example.com/asyncapi-only

go 1.26.2
GO
cat > consumer/events.go <<'GO'
package consumer

import events "example.com/asyncapi-only/libs/generated/asyncapi/shipping-go/generated"

func NewStatus() events.StatusChanged {
    return events.StatusChanged{}
}
GO
g connect --consumer=shipping-consumer --generated=shipping-go
"${nx_command[@]}" run shipping-consumer:build
"${nx_command[@]}" run shipping-consumer:test
test -f libs/generated/asyncapi/shipping-go/generated/StatusChanged.go
printf '%s\n' 'AsyncAPI bundle generated and shipping-consumer compiled.'
