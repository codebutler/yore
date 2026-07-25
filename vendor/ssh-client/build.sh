#!/usr/bin/env bash
# Build ssh-client.wasm (GOOS=js GOARCH=wasm) into this directory.
set -euo pipefail
cd "$(dirname "$0")"
# Keep wasm_exec.js in sync with the Go toolchain that builds the wasm.
if [ -f "$(go env GOROOT)/misc/wasm/wasm_exec.js" ]; then
  cp "$(go env GOROOT)/misc/wasm/wasm_exec.js" .
elif [ -f "$(go env GOROOT)/lib/wasm/wasm_exec.js" ]; then
  cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" .
fi
go mod tidy
GOOS=js GOARCH=wasm go build -o ssh-client.wasm .
echo "wrote $(pwd)/ssh-client.wasm ($(wc -c < ssh-client.wasm) bytes)"
