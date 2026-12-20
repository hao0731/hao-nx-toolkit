#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: sh %s PROTOBUF_TARBALL\n' "$0" >&2
  exit 2
fi
case "$1" in
  /*) archive=$1 ;;
  *) archive=$PWD/$1 ;;
esac
test -f "$archive"
demo=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
workspace=$(mktemp -d "${TMPDIR:-/tmp}/toolkit-protobuf.XXXXXX")
printf 'Demo workspace %s\n' "$workspace"
cd "$workspace"
printf '%s\n' '{"name":"toolkit-protobuf-demo","private":true}' > package.json
printf '%s\n' '{"analytics":false,"neverConnectToCloud":true}' > nx.json
npm install --save-dev --save-exact --no-audit --no-fund nx@24.0.0 "$archive"
npm exec nx -- generate @hao-nx-toolkit/protobuf:init --no-interactive
npm exec nx -- generate @hao-nx-toolkit/protobuf:contract --name=inventory-rpc --no-interactive
proto=contracts/protobuf/inventory-rpc/proto
mkdir -p "$proto/shop/inventory/v1"
mv "$proto/api/v1/api.proto" "$workspace/scaffold.proto"
cp "$demo/inventory.proto" "$proto/shop/inventory/v1/inventory.proto"
npm exec nx -- generate @hao-nx-toolkit/protobuf:codegen --contract=inventory-rpc --name=inventory-rpc-go --preset=go-grpc --no-interactive
npm exec nx -- run inventory-rpc:format-check --output-style=static
npm exec nx -- run inventory-rpc-go:codegen --output-style=static
npm exec nx -- run inventory-rpc-go:check-generated --output-style=static
cp "$demo/go.mod" "$demo/go.sum" "$demo/inventory_test.go" .
go test -mod=readonly -count=1 -v .
