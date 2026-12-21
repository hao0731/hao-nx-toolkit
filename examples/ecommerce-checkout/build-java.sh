#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  fulfillment-service) generated=libs/generated/asyncapi/order-events-java/generated ;;
  inventory-client-java) generated=libs/generated/protobuf/inventory-rpc-java/generated ;;
  *) echo "Unknown Java consumer $1" >&2; exit 2 ;;
esac

out="dist/$1"
mkdir -p "$out/classes"
bash ./mvnw -B org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath \
  "-Dmdep.outputFile=$PWD/$out/dependencies"
node --input-type=module - "$out/dependencies" <<'JS'
import { strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, delimiter } from 'node:path';
const classpath = readFileSync(process.argv[2], 'utf8').trim();
const actual = classpath.split(delimiter).map((jar) => {
  const digest = createHash('sha256').update(readFileSync(jar)).digest('hex');
  return basename(jar) + ' ' + digest;
});
strictEqual(actual.sort().join('\n'), readFileSync('java-dependencies.lock', 'utf8').trim());
JS
sources=()
while IFS= read -r -d '' source; do sources+=("$source"); done < <(find "$generated" "apps/$1" -name '*.java' -print0)
javac -encoding UTF-8 -cp "$(cat "$out/dependencies")" -d "$out/classes" "${sources[@]}"
