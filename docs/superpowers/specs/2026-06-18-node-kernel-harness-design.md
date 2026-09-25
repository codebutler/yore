# Node kernel harness — design

**Date:** 2026-06-18
**Status:** approved (design); implementation pending

## Goal

Boot the linux-wasm guest (`vmlinux.wasm`) to a root shell **from Node**, with no
Chromium/Playwright, so we can iterate and run automated tests far faster than the
~30–60 s headless-browser boot. The harness reuses pc's existing browser runtime
(`js/linux/boot.js`, the 9P server/protocol, the vendored
`vendor/linux-wasm/runtime/*`) **unchanged** — it is a pure shim layer plus a thin
driver. No edits to `boot.js`, `kernel-worker.js`, `kernel-host.js`, or the 9P code.

It reproduces the full "nix-system" boot the project already runs in-browser:
served-closure `/nix` overlay → busybox-init → getty → autologin → root shell, with
the Nix binary cache mounted so `nix-env -iA <pkg>` substitutes.

## Why this is feasible (findings)

The browser surface of the runtime is tiny:

- The 9P server + protocol + `MemVfs` already run headless today — the `bun test`
  suite (`js/linux/ninep/server.test.js`, `transport.test.js`) exercises them with
  no browser.
- `boot.js` fetches `vmlinux.wasm` / `initramfs.cpio.gz` via `fetch()`, creates a
  shared `WebAssembly.Memory`, and spawns **one Web Worker per CPU/task**
  (`kernel-worker.js`) via `sdk/platform/make-worker.ts`. `make-worker.js` already falls back
  to a plain `new Worker(url, {type:"module"})` when no service worker controls the
  page — which is always true under Node.
- The worker side only touches `self.onmessage` / `self.postMessage` /
  `self.onmessageerror`.
- The 9P server loop is an `Atomics.waitAsync` loop on the main thread.

Node v24 provides every primitive: `worker_threads` shares `WebAssembly.Memory`
(shared) and `WebAssembly.Module` across threads via structured clone, plus global
`fetch`, `Atomics.waitAsync`, and `WebAssembly`. The only gaps are: Node's native
`fetch` rejects `file:` URLs; Node has no global `Worker`; and Node workers expose
`parentPort`, not `self`. All three are shimmable without touching pc code.

## Location

`~/Code/pc/scripts/linux-demo/node-kernel/` — next to the existing `.mjs`
harnesses, importing `js/linux/boot.js` and the vendored artifacts directly.
Consumes nix-wasm's built artifacts (already vendored at
`vendor/linux-wasm/{vmlinux.wasm,initramfs.cpio.gz,store.json,nix-cache/}`).

## Components

### 1. `web-shims.mjs` (main-thread shims; side-effect import)

- **`globalThis.Worker`** — a Web-Worker-shaped facade over `node:worker_threads`.
  `new Worker(url, {type:"module"})` → a Node `Worker` running `worker-bootstrap.mjs`
  with `workerData = { realUrl: String(url) }`. Maps the event/method surface the
  host uses: `.onmessage` (← node `'message'`), `.onmessageerror`, `.postMessage`
  (with transfer list), `.terminate()`. `WebAssembly.Module` and the shared
  `WebAssembly.Memory` pass through worker_threads' structured clone unchanged.
- **`fetch`** — wrap native `fetch`; intercept `file:` URLs and read from disk,
  returning a minimal `Response` (`.ok`, `.status`, `.arrayBuffer()`, `.text()`,
  `.json()`). http(s) pass through to native `fetch`. Covers `vmlinux.wasm`,
  `initramfs.cpio.gz`, `store.json`, the closure's lazy `store-content/<sha>` blobs,
  and the `nix-cache/` narinfo/nar files.

### 2. `worker-bootstrap.mjs` (Node worker entry)

Runs inside each Node worker thread. Before importing the real worker:
- Installs a `self` global object: `self.postMessage(...)` → `parentPort.postMessage`,
  `parentPort.on('message', e => self.onmessage?.({data:e}))`, and
  `self.onmessageerror`. Sets `globalThis.self = self`.
- Re-applies the `fetch` file-URL shim (workers may fetch too).
- Dynamic-imports the real worker via `workerData.realUrl`
  (`vendor/linux-wasm/runtime/kernel-worker.js`), which then wires `self.onmessage`.

### 3. `boot-node.mjs` (driver + library API)

- Imports `web-shims.mjs` for side effects, then `bootLinux` from
  `../../js/linux/boot.js`, plus `createNixClosureStore`, `createNixCacheExport`,
  and `MemVfs`.
- Builds `file://` URLs to the vendored artifacts and calls `bootLinux()` mirroring
  `sdk/lib/linux.ts` (the production nix-system wiring): `vfs` = MemVfs
  for the writable `/mnt/yore` mount, `nixStore` = `createNixClosureStore(store.json)`,
  `nixCache` = `createNixCacheExport(nix-cache)`.
- Returns a session object:
  - `consoleCount`, `console(n)` — raw byte duplex (passthrough to boot.js).
  - Per-console transcript buffer.
  - **Expect API**: `send(str)`, `waitForOutput(re, ms)`, `snapshot()` — the same
    shape `smoke.mjs` uses today against the page, so tests port over directly.
  - `kill()` — terminate all workers + stop the 9P loop.

### 4. `attach.mjs` (interactive REPL front-end)

`node attach.mjs` → boots, sets stdin raw mode, pipes stdin → `console(0).write`
and `console(0).onData` → stdout. A detach/kill key (e.g. Ctrl-]) tears down and
exits.

### 5. `smoke-node.mjs` (Node port of the smoke test)

Ports `smoke.mjs`'s assertions to the expect API with no Playwright: boot to prompt
→ read a seeded 9P file → write/overwrite/append round-trip → `ls` → and the
nix-system check `nix-env -iA sl`. Exit codes match `smoke.mjs` (0 pass / 1 fail /
2 inconclusive-panic).

## Data flow

Identical to the browser path: 9P server runs on the **main thread** (Node event
loop + `Atomics.waitAsync` ring), kernel CPU/task workers are **node worker_threads**
sharing one `WebAssembly.Memory`; each task worker's `wasm_driver_9p_request` drives
the ring → the 9P server → MemVfs / closure store / nix-cache. Console bytes flow
through the host console callbacks → `boot.js`'s per-`vtermno` console duplex → the
harness's transcript + stdout.

## Error handling

- Boot-panic detection: poll transcript for `/panic/i` → inconclusive (exit 2).
- `waitForOutput` timeout returns false; tests assert on it.
- Worker `'error'` events propagate (reject the boot promise / log).
- `kill()` calls `.terminate()` on every worker and stops the server loop; the REPL
  restores cooked stdin on exit.

## Build / iterate plan (TDD-style)

1. **MVP — prove the worker bridge** (the one real risk): shims + boot-node minimal,
   boot to a shell prompt and run one command end-to-end. This validates that node
   worker_threads share the `WebAssembly.Memory`, accept the posted
   `WebAssembly.Module`, and that `Atomics.waitAsync` drives the ring.
2. Expect API (`send`/`waitForOutput`/`snapshot`) + transcript buffer.
3. `attach.mjs` interactive REPL.
4. `smoke-node.mjs` — port the read/write/ls + `nix-env -iA sl` assertions.

## Implementation risks to verify in the MVP

- **(a)** `store-content/<sha>` lazy-blob URLs resolve correctly under `file://`
  (confirm the blobs exist next to `store.json` and `rec.url` resolves to them).
- **(b)** `kernel-worker.js` touches no browser global beyond `self` (a `window.`
  reference exists at one site — confirm it's on a dead/guarded path under Node).
- **(c)** `MemVfs` seed/export API (constructor + how to pre-seed a file for the
  read-path test).

## Non-goals (YAGNI)

- No graphics / canvas / Wayland surface — console only.
- No multi-tty UI; the harness can expose multiple consoles but the REPL drives one.
- Not a replacement for the in-browser Linux app; this is a test/dev harness.
- No changes to the vendored runtime or `boot.js`.
