#!/usr/bin/env bash
# Build tailscale.wasm (GOOS=js GOARCH=wasm) into this directory.
set -euo pipefail
cd "$(dirname "$0")"

# Keep wasm_exec.js in sync with the Go toolchain that builds the wasm.
if [ -f "$(go env GOROOT)/lib/wasm/wasm_exec.js" ]; then
  cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" .
elif [ -f "$(go env GOROOT)/misc/wasm/wasm_exec.js" ]; then
  cp "$(go env GOROOT)/misc/wasm/wasm_exec.js" .
else
  echo "wasm_exec.js not found in $(go env GOROOT)" >&2
  exit 1
fi

OMIT_TAGS="ts_omit_aws,ts_omit_bird,ts_omit_capture,ts_omit_completion,ts_omit_completion_scripts,ts_omit_desktop_sessions,ts_omit_kube,ts_omit_ssh,ts_omit_tap,ts_omit_wakeonlan"
go mod tidy
GOOS=js GOARCH=wasm go build -trimpath -tags "$OMIT_TAGS" -ldflags="-s -w" -o tailscale.wasm .
gzip -9 -f -n tailscale.wasm
echo "wrote $(pwd)/tailscale.wasm.gz ($(wc -c < tailscale.wasm.gz) bytes)"
