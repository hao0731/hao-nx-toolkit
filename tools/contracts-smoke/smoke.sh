#!/usr/bin/env bash
set -euo pipefail

fixtures="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/contracts-smoke.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
cp "$fixtures"/package*.json "$work/"
cp "$fixtures"/runtime/{go.mod,go.sum,smoke_test.go,pom.xml} "$work/"
cp -R "$fixtures/protobuf" "$work/protobuf"
cd "$work"

npm ci --no-audit --no-fund
export NODE_PATH="$work/node_modules"
export PATH="$work/node_modules/.bin:$PATH"

echo "Validating and bundling AsyncAPI 3.0.0"
node "$fixtures/asyncapi.cjs" "$work/bundled.yaml"
spectral lint -r "$fixtures/asyncapi/spectral.yaml" bundled.yaml
sed 's/title: Orders/title: Unexpected/' bundled.yaml > rule-violation.yaml
status=0
spectral lint -r "$fixtures/asyncapi/spectral.yaml" rule-violation.yaml > spectral.log 2>&1 || status=$?
cat spectral.log
test "$status" -eq 1
grep -F 'error  orders-title' spectral.log
node "$fixtures/models.cjs" "$work/bundled.yaml" "$work"

echo "Building and generating from a Buf image"
buf --version
protoc --version
protoc-gen-go --version
protoc-gen-go-grpc --version
(
  cd protobuf
  buf lint
  buf format --diff --exit-code
  buf build -o "$work/schema.binpb"
)
buf generate schema.binpb --template protobuf/buf.gen.yaml
buf breaking schema.binpb --against schema.binpb --config protobuf/buf.yaml
sed '/rpc ReserveStock(/d' protobuf/proto/shop/inventory/v1/inventory.proto > removed-rpc.proto
cp removed-rpc.proto protobuf/proto/shop/inventory/v1/inventory.proto
buf build protobuf -o removed-rpc.binpb
status=0
buf breaking removed-rpc.binpb --against schema.binpb --config protobuf/buf.yaml > breaking.log 2>&1 || status=$?
cat breaking.log
test "$status" -eq 100
grep -F 'Previously present RPC "ReserveStock"' breaking.log

echo "Compiling generated code and testing JSON and loopback RPC"
mvn -B org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath -Dmdep.outputFile="$work/classpath"
mkdir classes
find java -name '*.java' -print0 | xargs -0 javac -cp "$(cat classpath)" -d classes "$fixtures/runtime/Exercise.java"
SMOKE_CLASSPATH="$work/classes:$(cat classpath)" go test -mod=readonly -count=1 -v .
