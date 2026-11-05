#!/bin/bash
# Builds the typed nix-wasm runtime as a scriptc executable.
#   build.sh <nix-wasm checkout> <js-variant runtime/ from ../prepare.sh> <scriptc cli main.js> <output>
# The checkout's HEAD is exported (codebutler/nix-wasm runtime-strict-types or
# later), then apply-shims.py and apply-env.py make the scriptc variant.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
api=$(cd "$here/../.." && pwd)/wasm-api.ts
nixwasm=$1 jsvariant=$2 scriptc=$3 out=$4
work=$(mktemp -d)
(cd "$nixwasm" && git archive HEAD runtime) | tar -x -C "$work"
cd "$work/runtime"
python3 "$here/apply-shims.py" "$api" "$jsvariant"
python3 "$here/apply-env.py"
node "$scriptc" build demo/node/yore-baseline.mjs --ffi ffi-api.json -o "$out"
echo "built $out from $work/runtime"
