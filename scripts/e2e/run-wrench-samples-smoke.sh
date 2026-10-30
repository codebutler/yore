#!/usr/bin/env bash
set -euo pipefail

port="${1:?usage: run-wrench-samples-smoke.sh <dev-server port>}"
# New session name means a new browser profile; Stores and Contacts.json persist.
smoke_session="wrench-smoke-${RANDOM}-${RANDOM}-$$"
trap 'bunx agent-browser --session "$smoke_session" close >/dev/null 2>&1 || true' EXIT

bunx agent-browser --session "$smoke_session" \
  --args "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader" \
  open "http://127.0.0.1:${port}/?user=WrenchSmokeCI&saver=0&welcome=0&mocknet=1"
bun scripts/e2e/wrench-samples-smoke.mjs "$smoke_session"
