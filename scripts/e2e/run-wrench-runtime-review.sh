#!/usr/bin/env bash
set -euo pipefail

port="${1:?usage: run-wrench-runtime-review.sh <dev-server port>}"
review_session="wrench-runtime-${RANDOM}-${RANDOM}-$$"
trap 'bunx agent-browser --session "$review_session" close >/dev/null 2>&1 || true' EXIT

bunx agent-browser --session "$review_session" \
  --args "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader" \
  open "http://127.0.0.1:${port}/?user=WrenchRuntimeCI&saver=0&welcome=0&mocknet=1"
bun scripts/e2e/wrench-runtime-review.mjs "$review_session"
