#!/usr/bin/env bash
set -euo pipefail

port="${1:?usage: run-wrench-runtime-review.sh <dev-server port>}"
review_session="wrench-runtime-${RANDOM}-${RANDOM}-$$"
trap 'bunx agent-browser --session "$review_session" close >/dev/null 2>&1 || true' EXIT

# Keep launch args consistent across `open` and the child script's `eval` calls
# so agent-browser does not relaunch when AGENT_BROWSER_EXECUTABLE_PATH is set.
export AGENT_BROWSER_ARGS="${AGENT_BROWSER_ARGS:---no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader}"

bunx agent-browser --session "$review_session" \
  open "http://127.0.0.1:${port}/?user=WrenchRuntimeCI&saver=0&welcome=0&mocknet=1"
bun scripts/e2e/wrench-runtime-review.mjs "$review_session"
