#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  printf 'Usage: bash %s IMAGE\n' "$0" >&2
  exit 2
fi

image="$1"
fixture_dir="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$fixture_dir/../../.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"

# Use the same service that the installed-package test compiles and calls.
cp "$repository/examples/protobuf-only/inventory.proto" .
buf build inventory.proto -o schema.binpb
protoc_path="$(command -v protoc)"

# The fixture tag comes from Docker and must be usable as an unquoted YAML scalar.
[[ "$image" =~ ^[[:alnum:]./_:@-]+$ ]]
cat > host.yaml <<YAML
version: v2
plugins:
  - protoc_builtin: java
    protoc_path: "$protoc_path"
    out: generated/messages
  - local: [docker, run, --rm, -i, --pull=never, --network=none, "$image"]
    out: generated/grpc
YAML
buf generate schema.binpb --template host.yaml --output host

cat > container.yaml <<'YAML'
version: v2
plugins:
  - protoc_builtin: java
    protoc_path: /usr/local/bin/protoc
    out: generated/messages
  - local: /usr/local/bin/protoc-gen-grpc-java
    out: generated/grpc
YAML
mkdir container
docker run --rm --pull=never --network=none --read-only \
  --user "$(id -u):$(id -g)" --tmpfs /tmp --env HOME=/tmp \
  --mount "type=bind,src=$scratch/schema.binpb,dst=/input/schema.binpb,readonly" \
  --mount "type=bind,src=$scratch/container.yaml,dst=/input/buf.gen.yaml,readonly" \
  --mount "type=bind,src=$scratch/container,dst=/work" \
  --workdir /work --entrypoint /usr/local/bin/buf "$image" \
  generate /input/schema.binpb --template /input/buf.gen.yaml --output /work

grep -q 'class ReserveStockRequest' \
  host/generated/messages/com/example/shop/inventory/v1/ReserveStockRequest.java
grep -q 'class InventoryServiceGrpc' \
  host/generated/grpc/com/example/shop/inventory/v1/InventoryServiceGrpc.java
diff -r host/generated container/generated
printf 'Buf generated identical Java sources with a Docker plugin and a Docker runtime.\n'
