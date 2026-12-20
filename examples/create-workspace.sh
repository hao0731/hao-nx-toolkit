#!/bin/sh

# Source from a demo after validating arguments.
addon=
case "$1" in
  /*) core=$1 ;;
  *) core=$PWD/$1 ;;
esac
if [ "$#" -eq 2 ]; then
  case "$2" in
    /*) addon=$2 ;;
    *) addon=$PWD/$2 ;;
  esac
fi
test -f "$core"
if [ -n "$addon" ]; then test -f "$addon"; fi
workspace=$(mktemp -d "${TMPDIR:-/tmp}/toolkit-openapi.XXXXXX")
printf 'Demo workspace %s\n' "$workspace"
cd "$workspace"
printf '%s\n' '{"name":"toolkit-openapi-demo","private":true,"packageManager":"pnpm@11.20.0"}' > package.json
printf '%s\n' '{"analytics":false,"neverConnectToCloud":true}' > nx.json
printf '%s\n' 'allowBuilds:' '  nx: true' > pnpm-workspace.yaml
printf '%s\n' 'node_modules/' '.nx/' 'dist/' > .gitignore
if [ -n "$addon" ]; then
  pnpm add -D -E nx@24.0.0 "$core" "$addon"
else
  pnpm add -D -E nx@24.0.0 "$core"
fi
pnpm nx g @hao-nx-toolkit/openapi:init --skipFormat --no-interactive
