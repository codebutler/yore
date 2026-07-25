#!/usr/bin/env bash
# Build ssh-server.wasm (GOOS=js GOARCH=wasm) into this directory.
set -euo pipefail
cd "$(dirname "$0")"
go mod tidy
GOOS=js GOARCH=wasm go build -o ssh-server.wasm .
echo "wrote $(pwd)/ssh-server.wasm ($(wc -c < ssh-server.wasm) bytes)"
