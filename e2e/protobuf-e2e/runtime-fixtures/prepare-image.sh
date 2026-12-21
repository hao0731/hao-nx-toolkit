#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 || "$1" != --tag || -z "$2" ]]; then
  printf 'Usage: bash %s --tag IMAGE\n' "$0" >&2
  exit 2
fi

image="$2"
case "$(docker version --format '{{.Server.Arch}}')" in
  arm64)
    platform=linux/arm64
    buf_arch=aarch64
    maven_arch=aarch_64
    buf_sha=b8355fc0d75713e072f79356a800916787ec0a5f0e7a9a7709bcadcc6de50fdf
    protoc_sha=608546367dd64505f3a676f30fffb546941c833aaab0ae1002c615827807d54d
    grpc_sha=0613bddb0963d0bdccf07e021ae0783516648cdf733ee14cfc4d8d0249fa775a
    ;;
  amd64)
    platform=linux/amd64
    buf_arch=x64
    maven_arch=x86_64
    buf_sha=4d63e92dc6f6add5353954407403a0cdea5fb93c8837a7b638a7b53a2bf60629
    protoc_sha=d2c65c3ea5eeb59427f684ed3e0a0cd458386122fc9f1b98de946a7242b53d31
    grpc_sha=4f7596c60a137524b54f2b11d956fa200f3fe97678de1cddd827d10954250f7d
    ;;
  *)
    printf 'The Java fixture requires an arm64 or amd64 Docker daemon.\n' >&2
    exit 2
    ;;
esac

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
mkdir bin

download() {
  local url="$1" destination="$2" checksum="$3"
  curl --fail --silent --show-error --location --retry 3 \
    --connect-timeout 15 --max-time 240 --output "$destination" "$url"
  printf '%s  %s\n' "$checksum" "$destination" | shasum -a 256 --check
}

npm=https://registry.npmjs.org
maven=https://repo.maven.apache.org/maven2
download "$npm/@bufbuild/buf-linux-$buf_arch/-/buf-linux-$buf_arch-1.76.0.tgz" buf.tgz "$buf_sha"
tar -xOzf buf.tgz package/bin/buf > bin/buf
download "$maven/com/google/protobuf/protoc/4.35.1/protoc-4.35.1-linux-$maven_arch.exe" bin/protoc "$protoc_sha"
download "$maven/io/grpc/protoc-gen-grpc-java/1.81.0/protoc-gen-grpc-java-1.81.0-linux-$maven_arch.exe" bin/protoc-gen-grpc-java "$grpc_sha"

docker build --platform "$platform" --provenance=false --tag "$image" --file - bin <<'DOCKER'
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
COPY --chmod=0555 . /usr/local/bin
ENTRYPOINT ["/usr/local/bin/protoc-gen-grpc-java"]
DOCKER
