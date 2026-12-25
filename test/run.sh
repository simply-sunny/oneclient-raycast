#!/bin/bash
# Raycast's modules only load inside Raycast, so stand-ins are bundled; ONECLIENT_TEST_HOME=<empty folder> adds the real CLI.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -r "$out"' EXIT
npx esbuild test/*.test.ts --bundle --platform=node --outdir="$out" --log-level=warning \
  --alias:@raycast/api=./test/raycast-api.ts
export HOME="${ONECLIENT_TEST_HOME:-$HOME}" ONECLIENT_DISABLE_AUTOUPDATE=1
node --test "$out"/*.js
