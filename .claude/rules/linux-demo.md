---
paths:
  - "scripts/linux-demo/**"
---

# linux-demo — app-level Playwright harnesses

`scripts/linux-demo/` holds **three app-level Playwright harnesses** that drive
the Linux and Terminal apps in a real running desktop:

- **`close-crash.mjs`** — opens a Linux terminal window, closes it, and asserts
  no crash.
- **`survives-close.mjs`** — close → kernel stays (tray) → relaunch resumes →
  Shut Down tears down.
- **`shoot-newtab-menu.mjs`** — opens the New Terminal context menu and
  screenshots it.

Each boots the full desktop via `python3 dev-server.py <port>`, navigates with
`?user=<name>`, and drives the running app through `openApp('linux')` /
`openApp('terminal')` via `import('/js/app-registry.js')`.

## Engine-level testing has moved to nix-wasm

Boot/exec/9P/multitty/stress demos (the old `smoke.mjs`, `probe.mjs`,
`debug.mjs`, `exec*.mjs`, `multitty.mjs`, `wall.mjs`, `stress8.mjs`,
`resize.mjs`, `run.mjs`, `writes.mjs`, `applet-sweep.mjs`) now live in the
**nix-wasm** repo's `runtime/` package:

- **`runtime/node/smoke.mjs`** — full-boot smoke test (mounts, reads, writes,
  `ls`); the cheap default loop for guest/kernel changes.
- **`bun test` in `runtime/`** — unit tests for the 9P codec, VFS-backed server,
  ring + transport loop, host-call marshalling, and the `/Ctl` bridge.
- **`runtime/web/`** — browser demo pages for interactive bisection.

pc keeps `js/linux/ctl-bridge.test.js` (the ctl-device↔9P-server bridge) which
runs under `bun test js/` alongside the rest of the pc test suite.

## General Playwright discipline

- **Send ONE command per prompt.** Batching lines in a single `__sendInput()`
  drops everything after the first newline under newer Chromium builds. Poll for
  the prompt/output pattern instead of fixed sleeps.
- **Launch with `--no-sandbox`** (the container is sandboxed).
- **Skip the first-run Log On panel** via `?user=<name>`.
