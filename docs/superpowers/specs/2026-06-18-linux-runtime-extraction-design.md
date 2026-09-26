# Extract the linux-wasm JS runtime into nix-wasm; pc vendors it

**Date:** 2026-06-18
**Status:** design approved, ready for implementation plan
**Repos:** `nix-wasm` (gains the JS runtime package) · `pc` (vendors it, keeps a thin app)

## Problem

Today pc owns the entire JavaScript half of the linux-wasm guest. The kernel
host/worker pair is vendored under `vendor/linux-wasm/runtime/`, but everything
that drives it — `boot.js`, the 9P server (`js/linux/ninep/*`), the Nix store /
cache wiring (`js/linux/nix-*.js`), and the console session helper — lives in
pc's `sdk/lib/linux/internal/`. The `nix-wasm` repo builds the binary artifacts (kernel,
initramfs, store closure) **and owns the kernel-side half of the 9P transport**
(`patches/kernel/0001-9p-trans_yore.patch`), yet the JS host that implements the
other half of that exact contract lives in a different repo.

This split means the linux-wasm guest cannot run without pc's desktop, the 9P
transport contract is spread across two repos, and the boot/wiring logic is
already duplicated (pc's `kernel-service.js` and the node-kernel harness's
`boot-node.mjs` each assemble the same nix-system boot).

The node-kernel harness (PR #238, `scripts/linux-demo/node-kernel/`) already
proves the engine boots standalone from Node with an injected `MemVfs` and no pc
desktop code — so the engine is *already* cleanly dependency-injected. This work
makes that fact structural.

## Goal

- `nix-wasm` becomes fully self-contained: it can boot the guest to a root shell
  in **Node** (the existing node CLI, promoted out of pc) and in a **browser**
  (a new HTML example), with no dependency on pc.
- pc **vendors** the JS runtime like any other third-party dependency and keeps a
  lightweight `linux` app that integrates it into the desktop.
- No behavior change to the running guest, the 9P protocol, the kernel patches,
  or the artifact formats. This is code relocation + repackaging.

## The boundary — what moves, what stays

### Moves to `nix-wasm/runtime/` (the engine — zero pc dependencies)

| Source today | Destination |
|---|---|
| `js/linux/boot.js` | `runtime/boot.js` (worker URL simplifies to `./kernel-worker.js`) |
| `js/linux/ninep/*` (protocol, server, ring, transport, host-call, **mem-vfs**) | `runtime/ninep/` |
| `js/linux/nix-cache.js`, `nix-closure-store.js`, `nix-store.js` | `runtime/` |
| `makeConsoleSession` (extracted from `js/linux/session.js`) | `runtime/session.js` |
| `vendor/linux-wasm/runtime/kernel-host.js` + `kernel-worker.js` | `runtime/` (this code originated from linux-wasm's runtime lineage) |
| their co-located `*.test.js` | alongside, run under `bun test` in nix-wasm |

`session.js` splits: `makeConsoleSession` is generic console plumbing (its only
`sdk/system/files/internal` reference is the `openLinuxSession` default-vfs fallback). It moves to
the engine. The `openLinuxSession` convenience (defaulting `vfs` to pc's real
module) is **dropped** — every consumer passes its `vfs` explicitly.

### Stays in pc (the desktop glue)

- `sdk/lib/linux.js` → rewritten thin: a wrapper over `bootNixSystem`
  plus pc's own service concerns (console allocation, tray activity indicator,
  session set, shutdown hangup). It keeps the download-progress state machine and
  subscribes to the package's `onDownload` hook to drive the tray.
- `js/linux/ctl-mount.js` + `ctl-mount.test.js` and `sdk/system/files/internal/backends/ctl-device.js`
  (a pc-VFS backend feature mounted into the guest).
- `apps/linux/` (the kernel-service app) and `apps/terminal/` (the
  xterm/ghostty terminal UI — already separate; renders the engine's byte stream).
- A VFS adapter **only if** pc's `sdk/system/files/internal` shape ever drifts from the contract;
  today it matches, so this is a plain import.

### Unchanged

Binary artifacts (`vmlinux.wasm`, `initramfs.cpio.gz`, `store.json`,
`store-content/`, `nix-cache/`) stay nix-wasm build outputs vendored into pc.

## The package API + the VFS contract (the seam)

The engine's only coupling to a host is an injected **`vfs` interface**,
documented as the package's integration contract — the subset `ninep/server.js`
actually calls:

```
vfs.stat(path)      → record | null
vfs.list(path)      → entries
vfs.readBlob(path)  → Blob
vfs.write(path, rec)
vfs.mkdir(path)
```

`MemVfs` (moved with the engine) is the reference implementation and the test
double. pc's real `sdk/system/files/internal` already satisfies this surface.

Public exports from `runtime/index.js`:

```js
// High-level: resolves the 4 artifacts under baseUrl, wires nix store + cache,
// boots, returns the same handle as bootLinux. The one call pc + node + web make.
bootNixSystem({ vfs, baseUrl, onDownload?, consoleCount?, cmdline? })

// Low-level building blocks (custom setups, e.g. busybox-only no-nix boot):
bootLinux({ vfs, vmlinuxUrl, initrdUrl, nixStore?, nixCache?, consoleCount?, cmdline?, onLog? })
createNixClosureStore(storeJsonUrl)
createNixCacheExport(cacheDirUrl)
makeConsoleSession(console, hooks)
MemVfs
HVC_CONSOLES
```

`bootNixSystem` stays thin: it resolves the four artifact filenames under
`baseUrl`, calls `createNixClosureStore` + `createNixCacheExport`, then
`bootLinux`, forwarding `onDownload`. It does **not** absorb pc-specific concerns
(tray UI, console/session allocation) — those remain in pc's `kernel-service.js`.

## nix-wasm repo structure

```
nix-wasm/
  flake.nix, *.nix, patches/        ← existing Nix build (unchanged)
  runtime/                          ← NEW JS package
    index.js  boot.js  session.js
    nix-cache.js  nix-closure-store.js  nix-store.js
    ninep/    protocol.js server.js ring.js transport.js host-call.js mem-vfs.js
    kernel-host.js  kernel-worker.js
    *.test.js                       ← engine unit tests (bun test)
    node/   attach.mjs (REPL + expect API), smoke.mjs (full nix boot, 8 checks),
            boot-node.mjs, multitty / threads / exec demos
    web/    index.html  main.js  vendor/ghostty/   (vendored ghostty-web)
    package.json        bin: attach; scripts: test / lint / format / typecheck
    sync-to-pc.sh       copies the engine subset into pc/vendor/linux-wasm/runtime/
```

- nix-wasm adopts the same four JS CI gates pc uses (`bun test`, `oxlint`,
  `oxfmt`, `tsc`) scoped to `runtime/` — matching pc's discipline.
- The web demo vendors **ghostty-web** the same way pc does (a `vendor/build.sh`
  producing a self-contained `ghostty.mjs` + `entry.mjs`, API `init` / `Terminal`
  / `FitAddon`), and bridges `new Terminal()` / `.write(bytes)` / `onData` to
  `handle.console(0)` — write the engine's bytes to the terminal, send the
  terminal's input to the console, and forward `FitAddon` resize to the console.
- The node CLI is promoted from pc's `scripts/linux-demo/node-kernel/` (web-shims
  over `node:worker_threads`, `self` shim, `fetch` over `file://`, the expect API,
  the raw-tty REPL).

## pc after extraction

- `vendor/linux-wasm/runtime/` holds the **full engine source tree** synced from
  nix-wasm (not just the two host/worker files). Excluded from pc's lint/tsc as
  all vendored code is; gated in nix-wasm instead.
- `sdk/lib/linux/internal/` shrinks to `kernel-service.js` (thin) + `ctl-mount.js`. The old
  engine files (`boot.js`, `ninep/`, `nix-*.js`, `session.js`'s engine half) are
  deleted.
- `kernel-service.js` imports `bootNixSystem` from
  `../../vendor/linux-wasm/runtime/index.js`, passing `vfs`, `baseUrl` =
  `vendor/linux-wasm/`, and an `onDownload` that feeds its tray activity state.
- Engine harnesses removed from `scripts/linux-demo/`; only app-level Playwright
  tests stay (the yore-window terminal, tray, desktop VFS mount).
- Docs updated **in the same change**: `vendor/linux-wasm/SOURCE.md` (runtime now
  = the whole engine), `docs/linux.md` (per `.claude/rules/linux.md`), and the
  `CLAUDE.md` SDK index entry for the linux app.

## Vendor-sync mechanism

`nix-wasm/runtime/sync-to-pc.sh <pc-path>` copies the engine subset —
`index.js`, `boot.js`, `session.js`, `nix-*.js`, `ninep/`, `kernel-host.js`,
`kernel-worker.js` — into `pc/vendor/linux-wasm/runtime/`, **excluding** `node/`,
`web/`, `*.test.js`, `package.json`, `sync-to-pc.sh`. The copied tree is
browser-native ESM with relative imports and zero third-party deps, so it runs
as-is. The script stamps a provenance line (nix-wasm commit SHA + date) into
`vendor/linux-wasm/SOURCE.md`, matching the "build there, copy the output" model
already documented for the binary artifacts.

## Sequencing — two PRs, nix-wasm first

1. **nix-wasm PR.** Receive the engine source; make it self-contained (drop the
   pc-default-vfs fallback); add `package.json` + the four gates; port the node
   CLI; build the ghostty web demo; add `sync-to-pc.sh`. Green when `bun test
   runtime/` passes, the node `smoke.mjs` boots a full nix system to a shell, and
   the browser demo boots interactively. Merge.
2. **pc PR.** Run `sync-to-pc.sh` to populate `vendor/linux-wasm/runtime/`;
   rewrite `kernel-service.js` thin; delete the old `sdk/lib/linux/internal` engine files and
   the engine harnesses; update docs. Green when the four pc gates pass and the
   **Linux app boots to a shell in the desktop** under Playwright (per CLAUDE.md
   visual-verify rule), with before/after screenshots committed. Merge.

## Testing & CI

- Engine unit tests run in **nix-wasm** (`bun test runtime/`). pc's `bun test
  js/` no longer covers them.
- pc adds **no** vendor-smoke (decision: rely on nix-wasm's gate + pc's
  app-level Playwright boot test as the integration check). The Playwright boot
  is what catches a bad vendor sync.
- nix-wasm's node `smoke.mjs` (full nix boot, 8 checks) + the browser demo are
  its self-containment proof.

## Non-goals

- No change to the 9P protocol, kernel patches, musl patches, or artifact
  formats.
- No change to pc's Terminal app rendering (xterm/ghostty) — it already consumes
  only the engine's byte stream.
- No new guest capabilities.

## Risks

- **Vendor drift** — the synced tree can lag nix-wasm. Mitigation: `sync-to-pc.sh`
  stamps the source commit SHA into `SOURCE.md`.
- **Relative worker URL** — `boot.js` moving into `runtime/` changes how
  `kernel-worker.js` resolves. Covered by nix-wasm's node smoke and pc's
  Playwright boot before either PR merges.
- **Two-repo coordination** — pc's PR depends on nix-wasm's merge. Strict
  ordering (nix-wasm first) avoids vendoring an unmerged tree.
