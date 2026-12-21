#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || $1 != /* || "$(uname -s)-$(uname -m)" != Linux-x86_64 ]]; then
  echo "Usage on Linux x86_64: bash $0 /absolute/tools-directory" >&2
  exit 2
fi

root="$1"
mkdir -p "$root/bin"
cd "$root"
central=https://repo.maven.apache.org/maven2

fetch() {
  local url="$1" file="$2" digest="$3"
  curl --fail --silent --show-error --retry 3 "$url" -o "$file"
  printf '%s  %s\n' "$digest" "$file" | sha256sum --check --status
}

fetch "$central/com/google/protobuf/protoc/4.35.1/protoc-4.35.1-linux-x86_64.exe" \
  bin/protoc d2c65c3ea5eeb59427f684ed3e0a0cd458386122fc9f1b98de946a7242b53d31
fetch "$central/io/grpc/protoc-gen-grpc-java/1.81.0/protoc-gen-grpc-java-1.81.0-linux-x86_64.exe" \
  bin/protoc-gen-grpc-java 4f7596c60a137524b54f2b11d956fa200f3fe97678de1cddd827d10954250f7d
maven=apache-maven-3.9.11
fetch "$central/org/apache/maven/apache-maven/3.9.11/$maven-bin.zip" \
  "$maven-bin.zip" 0d7125e8c91097b36edb990ea5934e6c68b4440eef4ea96510a0f6815e7eeadb
unzip -oq "$maven-bin.zip"
chmod +x bin/protoc bin/protoc-gen-grpc-java

bin/protoc --version >&2
"$maven/bin/mvn" --version >&2
printf '%s\n' "$root/bin" "$root/$maven/bin"
