#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || $1 != /* || $2 != /* ]]; then
  echo "Usage: bash $0 /absolute/asyncapi.tgz /absolute/protobuf.tgz" >&2
  exit 2
fi

example="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
examples="$(dirname "$example")"
work="$(mktemp -d "${TMPDIR:-/tmp}/toolkit-checkout.XXXXXXXX")"
if [[ "${TOOLKIT_CHECKOUT_KEEP_WORKSPACE:-0}" == 1 ]]; then
  printf 'Checkout workspace %s\n' "$work"
else
  trap 'rm -rf "$work"' EXIT
fi
cp "$1" "$work/asyncapi.tgz"
cp "$2" "$work/protobuf.tgz"
cd "$work"
cp "$examples"/protobuf-only/{go.mod,go.sum} .
cp "$example"/{mvnw,pom.xml,build-java.sh,java-dependencies.lock} .
cp -R "$example"/{.mvn,apps,checkout-e2e} .
cp "$examples/protobuf-only/InventoryClient.java" apps/inventory-client-java/
cp -R "$examples/asyncapi-only/templates" .

export NX_DAEMON=false NX_NO_CLOUD=true
export GOBIN="$work/tool-bin"
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
export PATH="$GOBIN:$PATH"
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
writeFileSync('package.json', JSON.stringify({
  name: 'toolkit-checkout',
  private: true,
  devDependencies: {
    nx: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
    '@hao-nx-toolkit/asyncapi': 'file:./asyncapi.tgz',
    '@hao-nx-toolkit/protobuf': 'file:./protobuf.tgz',
  },
}));
JS
printf '%s\n' '{"analytics":false,"neverConnectToCloud":true}' > nx.json
npm install --no-audit --no-fund
node -e "require('node:assert/strict').equal(require('nx/package.json').version, process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0')"

nx() { npm exec -- nx "$@"; }
generate() {
  nx generate "@hao-nx-toolkit/$1" "${@:2}" --no-interactive
}
generate asyncapi:init --models --skipFormat
generate protobuf:init --skipFormat
generate asyncapi:contract --name=order-events --directory=contracts/asyncapi/order
cp "$example/order-events.yaml" contracts/asyncapi/order/asyncapi.yaml
generate protobuf:contract --name=inventory-rpc --directory=contracts/protobuf/inventory
proto=contracts/protobuf/inventory/proto
rm "$proto/api/v1/api.proto"
mkdir -p "$proto/shop/inventory/v1"
cp "$examples/protobuf-only/inventory.proto" "$proto/shop/inventory/v1/"
generate protobuf:codegen --contract=inventory-rpc --name=inventory-rpc-go --preset=go-grpc --generatedMode=ephemeral
generate protobuf:codegen --contract=inventory-rpc --name=inventory-rpc-java --preset=java-grpc --generatedMode=ephemeral
generate asyncapi:models --contract=order-events --name=order-events-go --language=go --package=orderevents --generatedMode=ephemeral
generate asyncapi:models --contract=order-events --name=order-events-java --language=java --package=com.example.order.events --generatedMode=ephemeral
generate asyncapi:template --contract=order-events --name=order-ports-go --template=templates/go-ports --modelProject=order-events-go --generatedMode=ephemeral \
  '--parameters={"package":"orderports","role":"publisher","modelImport":"example.com/shop/libs/generated/asyncapi/order-events-go/generated"}'

node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
const builds = {
  'order-service': 'go build -mod=readonly ./apps/order-service',
  'inventory-service': 'go build -mod=readonly ./apps/inventory-service',
  'fulfillment-service': 'bash build-java.sh fulfillment-service',
  'inventory-client-java': 'bash build-java.sh inventory-client-java',
};
for (const [name, command] of Object.entries(builds)) {
  writeFileSync('apps/' + name + '/project.json', JSON.stringify({
    name,
    targets: { build: { command, cache: false } },
  }));
}
writeFileSync('checkout-e2e/project.json', JSON.stringify({
  name: 'checkout-e2e',
  implicitDependencies: Object.keys(builds),
  targets: {
    e2e: {
      dependsOn: ['^build'],
      command: 'go test -mod=readonly -count=1 -v ./checkout-e2e',
      cache: false,
    },
  },
}));
JS

generate protobuf:connect --consumer=inventory-service --generated=inventory-rpc-go --targets=build
generate protobuf:connect --consumer=order-service --generated=inventory-rpc-go --targets=build
generate protobuf:connect --consumer=inventory-client-java --generated=inventory-rpc-java --targets=build
generate asyncapi:connect --consumer=order-service --generated=order-events-go --targets=build
generate asyncapi:connect --consumer=order-service --generated=order-ports-go --targets=build
generate asyncapi:connect --consumer=fulfillment-service --generated=order-events-java --targets=build
nx run checkout-e2e:e2e --output-style=static
