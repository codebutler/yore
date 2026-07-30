# linux-wasm Runtime — pc Vendoring (Phase B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make pc vendor the linux-wasm JS engine from nix-wasm (Phase A / PR #5) and shrink pc's Linux code to a thin desktop-integration layer, with no change to the running Linux app.

**Architecture:** pc stops owning the engine. The full engine tree is vendored under `vendor/linux-wasm/runtime/` via nix-wasm's `sync-to-pc.sh`. `js/linux/kernel-service.js` is rewritten to call the package's high-level `bootNixSystem({ vfs, baseUrl })` (wrapping its real VFS with `withCtlDevice` first); pc's old engine files (`boot.js`, `ninep/*`, `nix-*.js`, the engine half of `session.js`) and the engine-level dev harnesses are deleted. pc keeps only the desktop glue: `kernel-service.js` (thin), `ctl-mount.js`, the Linux app, and app-level Playwright tests.

**Tech Stack:** Vanilla ES modules (no build step). pc's four CI gates: `bun run typecheck` (tsc, `jsconfig.json` includes `js/**`, excludes `vendor/**`), `bun run lint` (oxlint, scoped to `js`, zero warnings), `bun run format:check` (oxfmt, scoped to `js`), `bun test js/`. Visual verification via headless Playwright/Chromium.

## Global Constraints

- **Never hand-edit `vendor/linux-wasm/runtime/`.** It is a vendored build output, refreshed only by nix-wasm's `runtime/sync-to-pc.sh`. (pc's "rebuild, never hand-edit vendored" rule.)
- **The engine is consumed only through `vendor/linux-wasm/runtime/index.js`** — pc code imports `bootNixSystem`, `makeConsoleSession`, `MemVfs`, `HVC_CONSOLES` from there. No pc module re-implements boot/9P/nix wiring.
- **`withCtlDevice` stays in pc** (`js/linux/ctl-mount.js`) and wraps pc's VFS *before* it is passed to `bootNixSystem` — the engine's `boot.js` no longer has a `ctl` option.
- **No behavior change to the running Linux app.** This is internal rewiring + deletion; the before/after desktop screenshots must look identical.
- **Four CI gates green:** `bun run typecheck`, `bun run lint`, `bun run format:check`, `bun test js/`. Run all four locally before the PR.
- **Visual verification is mandatory** (CLAUDE.md): the Linux app must boot to a shell *in the desktop* under Playwright; commit **before AND after** screenshots under `.screenshots/<branch>/` each with a matching `.md` sidecar.
- **Never `git add -A` / `git commit -a`.** Stage explicitly by path.
- **Update `docs/linux.md` in the same change** that alters architecture (`.claude/rules/linux.md`).
- Open a PR when the gates pass and the app is visually verified (CLAUDE.md).

**Engine source for vendoring:** nix-wasm PR #5 (`linux-wasm-runtime`). Prefer syncing from nix-wasm's merged `master` once #5 lands; until then the local worktree at `/home/vbvntv/Code/nix-wasm-worktrees/linux-wasm-runtime` holds the branch tip (commit `bbc4fd0` or later) and its `runtime/sync-to-pc.sh` is the source. The plan references `$NIXWASM_RUNTIME` = `/home/vbvntv/Code/nix-wasm-worktrees/linux-wasm-runtime/runtime`; substitute a merged-master checkout's `runtime/` if #5 has merged.

---

### Task 1: Vendor the engine tree + update SOURCE.md

Replace the two-file `vendor/linux-wasm/runtime/` (currently just `kernel-host.js` + `kernel-worker.js`) with the full engine tree, using nix-wasm's sync script.

**Files:**
- Modify (replace): `vendor/linux-wasm/runtime/` (becomes the full engine tree)
- Modify: `vendor/linux-wasm/SOURCE.md` (the `runtime/` description + provenance stamp)

**Interfaces:**
- Produces: `vendor/linux-wasm/runtime/index.js` exporting `bootNixSystem({ vfs, baseUrl, onDownload?, onModuleCached?, consoleCount?, cmdline?, onLog?, nix? })`, `bootLinux`, `makeConsoleSession(console, hooks?)`, `createNixClosureStore`, `createNixCacheExport`, `createNixStore`, `MemVfs`, `HVC_CONSOLES`, `DEFAULT_CMDLINE`. The boot handle: `{ consoleCount, console(vt) → { write, onData, resize, reset }, kill() }`. The engine's `ninep/` (protocol/server/ring/transport/host-call/mem-vfs) lands under `vendor/linux-wasm/runtime/ninep/`.

- [ ] **Step 1: Run the sync script** (it `rm -rf`s the dest runtime dir and copies the engine subset)

Run (substitute the pc worktree root for the target):
```bash
/home/vbvntv/Code/nix-wasm-worktrees/linux-wasm-runtime/runtime/sync-to-pc.sh "$(git rev-parse --show-toplevel)"
```
Expected output: `synced engine → …/vendor/linux-wasm/runtime (nix-wasm@<sha>)`.

- [ ] **Step 2: Verify the vendored tree**

Run:
```bash
ls vendor/linux-wasm/runtime          # 10 root .js (index, boot, boot-nix-system, session, nix-cache, nix-closure-store, nix-store, kernel-host, kernel-worker, make-worker) + ninep/
ls vendor/linux-wasm/runtime/ninep    # protocol.js server.js ring.js transport.js host-call.js mem-vfs.js
test ! -e vendor/linux-wasm/runtime/node && test ! -e vendor/linux-wasm/runtime/web && echo "ok: no node/web/"
```
Expected: the 10 root files + `ninep/` (6 files); no `node/`, `web/`, `*.test.js`, or `package.json`.

- [ ] **Step 3: Dangling-import audit on the vendored tree**

Run:
```bash
find vendor/linux-wasm/runtime -name '*.js' -exec grep -nE "from ['\"]" {} + | grep -vE "from ['\"]\./" | grep -vE "bun:test"
```
Expected: **no output** (every import resolves to a local sibling). If anything appears, the sync is wrong — stop and report.

- [ ] **Step 4: Confirm the artifacts the engine needs are present next to runtime/**

Run: `ls vendor/linux-wasm/{vmlinux.wasm,initramfs.cpio.gz,store.json,nix-cache,store-content}`
Expected: all present (unchanged binary artifacts). `bootNixSystem({ baseUrl: vendor/linux-wasm/ })` resolves these.

- [ ] **Step 5: Update `vendor/linux-wasm/SOURCE.md`**

The sync script appends/updates a `<!-- runtime-sync -->` provenance line. Additionally, edit the prose: the `runtime/kernel-host.js`, `runtime/kernel-worker.js` row in the "Artifacts pc loads" table should now describe the **whole vendored engine** (`runtime/index.js` is the entry; `boot.js`, `ninep/`, the nix store/cache wiring, `make-worker.js`, and the kernel host/worker all live here, synced from nix-wasm — pc no longer owns this JS). Keep it factual and short.

- [ ] **Step 6: Commit**

```bash
git add vendor/linux-wasm/runtime vendor/linux-wasm/SOURCE.md
git commit -m "vendor(linux-wasm): sync the full JS engine from nix-wasm runtime/"
```
(`git add vendor/linux-wasm/runtime` stages the whole synced tree — that's the intended unit here. Do NOT `git add -A`.)

---

### Task 2: Rewrite `kernel-service.js` thin + repoint the app's import

Point pc's kernel service at the vendored `bootNixSystem`, wrapping its VFS with `withCtlDevice`. Remove the now-vendored boot/nix wiring. Repoint the app's `HVC_CONSOLES` import.

**Files:**
- Modify: `js/linux/kernel-service.js`
- Modify: `js/apps/linux/index.js:22`

**Interfaces:**
- Consumes: `bootNixSystem`, `makeConsoleSession`, `HVC_CONSOLES` from `vendor/linux-wasm/runtime/index.js`; `withCtlDevice` from `./ctl-mount.js`.
- Produces: `createKernelService({ vfs?, ctl? })` returning `{ ensureBooted, openConsole, shutdown, isBooted, hasFreeConsole, onActivity }` — unchanged surface (the Linux app calls these).

- [ ] **Step 1: Replace the imports + module constants at the top of `kernel-service.js`**

Replace the current import block + the `NIX_CACHE_URL` / `STORE_MANIFEST_URL` consts (lines ~11–35) with:
```js
import { bootNixSystem, makeConsoleSession } from "../../vendor/linux-wasm/runtime/index.js";
import { withCtlDevice } from "./ctl-mount.js";
import * as vfs from "../vfs/index.js";

// The vendored engine + its build artifacts (vmlinux.wasm, initramfs.cpio.gz,
// store.json, nix-cache/) live under vendor/linux-wasm/; bootNixSystem resolves
// the four artifacts under this baseUrl, wires the read-only /nix closure store
// + /nix-cache binary cache, and boots. The engine itself is synced from
// nix-wasm — pc never builds or hand-edits it (see vendor/linux-wasm/SOURCE.md).
const ARTIFACTS_BASE = new URL("../../vendor/linux-wasm/", import.meta.url).href;
```
Delete the old imports of `./boot.js`, `./session.js`, `./nix-cache.js`, `./nix-closure-store.js` and the two URL consts.

- [ ] **Step 2: Rewrite `ensureBooted()`**

Replace the body of `ensureBooted()` (the `createNixCacheExport`/`createNixClosureStore`/`bootLinux` chain) with:
```js
function ensureBooted() {
  if (bootPromise) return bootPromise;
  // Wrap the real VFS with the /Ctl desktop-control device when the app injects
  // its seams (open/clipboard/notify), then hand it to the vendored engine. The
  // engine's boot.js no longer wraps ctl itself — pc owns ctl-mount.
  const baseVfs = opts.vfs || vfs;
  const wrappedVfs = opts.ctl ? withCtlDevice(baseVfs, opts.ctl) : baseVfs;
  bootPromise = bootNixSystem({
    vfs: wrappedVfs,
    baseUrl: ARTIFACTS_BASE,
    onDownload, // closure-store lazy-blob progress → tray activity
    onModuleCached: onCompiled, // a streamed tool finished compiling → close the indicator
  }).then((h) => {
    handle = h;
    return h;
  });
  return bootPromise;
}
```
Everything else in the file (the `activity`/`onActivity`/`onDownload`/`onCompiled` state machine, `openConsole` using `makeConsoleSession`, `shutdown`, `isBooted`, `hasFreeConsole`) stays unchanged — `makeConsoleSession` now resolves to the vendored import.

- [ ] **Step 3: Repoint the app's `HVC_CONSOLES` import**

In `js/apps/linux/index.js` line 22, change:
```js
import { HVC_CONSOLES } from "../../linux/boot.js";
```
to:
```js
import { HVC_CONSOLES } from "../../vendor/linux-wasm/runtime/index.js";
```

- [ ] **Step 4: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: clean. (jsconfig excludes `vendor/**`, so the vendored engine isn't checked, but tsc reads `index.js` for the types of the imported symbols. If tsc errors resolving a vendored type, confirm the import path is exactly `../../vendor/linux-wasm/runtime/index.js`.)

- [ ] **Step 5: Lint + format the two changed files**

Run: `bun run lint && bun run format:check`
Expected: pass (zero warnings). If format drifts, `bun run format` then re-stage.

- [ ] **Step 6: Commit**

```bash
git add js/linux/kernel-service.js js/apps/linux/index.js
git commit -m "refactor(linux): kernel-service boots via vendored bootNixSystem (withCtlDevice wrap)"
```

---

### Task 3: Move `ctl-bridge.test.js`, delete pc's old engine files

`ctl-bridge.test.js` tests pc's ctl-device against the 9P server — keep it, repointed to the vendored engine. Delete everything the engine relocation made dead.

**Files:**
- Move: `js/linux/ninep/ctl-bridge.test.js` → `js/linux/ctl-bridge.test.js` (repoint imports)
- Delete: `js/linux/boot.js`, `js/linux/session.js`, `js/linux/nix-cache.js`, `js/linux/nix-closure-store.js`, `js/linux/nix-closure-store.test.js`, `js/linux/nix-store.js`, `js/linux/nix-store.test.js`
- Delete (whole dir): `js/linux/ninep/` (after moving `ctl-bridge.test.js` out)
- Keep: `js/linux/kernel-service.js`, `js/linux/ctl-mount.js`, `js/linux/ctl-mount.test.js`, `js/linux/ctl-bridge.test.js` (moved)

**Interfaces:**
- Consumes: the vendored `vendor/linux-wasm/runtime/ninep/{protocol,server,mem-vfs}.js` (from Task 1).

- [ ] **Step 1: Move `ctl-bridge.test.js` and repoint its engine imports**

```bash
git mv js/linux/ninep/ctl-bridge.test.js js/linux/ctl-bridge.test.js
```
Then edit `js/linux/ctl-bridge.test.js` imports — the three engine imports move from `./` (the old sibling ninep) to the vendored tree, and the ctl-device import depth changes by one level (it moved up out of `ninep/`):
```js
// BEFORE (in js/linux/ninep/):
import { P9, QT, DOTL_VERSION, NOFID, NOTAG, encode, decode } from "./protocol.js";
import { createNinePServer } from "./server.js";
import { MemVfs } from "./mem-vfs.js";
import { createCtlDevice } from "../../vfs/backends/ctl-device.js";
// AFTER (in js/linux/):
import { P9, QT, DOTL_VERSION, NOFID, NOTAG, encode, decode } from "../../vendor/linux-wasm/runtime/ninep/protocol.js";
import { createNinePServer } from "../../vendor/linux-wasm/runtime/ninep/server.js";
import { MemVfs } from "../../vendor/linux-wasm/runtime/ninep/mem-vfs.js";
import { createCtlDevice } from "../vfs/backends/ctl-device.js";
```

- [ ] **Step 2: Run the moved test to confirm it passes against the vendored engine**

Run: `bun test js/linux/ctl-bridge.test.js`
Expected: PASS (same test count as before the move). This proves pc's ctl-device still bridges correctly to the vendored 9P server.

- [ ] **Step 3: Delete the dead engine files**

```bash
git rm js/linux/boot.js js/linux/session.js \
       js/linux/nix-cache.js js/linux/nix-closure-store.js js/linux/nix-closure-store.test.js \
       js/linux/nix-store.js js/linux/nix-store.test.js
git rm -r js/linux/ninep
```

- [ ] **Step 4: Confirm no dangling references to the deleted files remain under `js/`**

Run:
```bash
grep -rnE "linux/(boot|session|nix-cache|nix-closure-store|nix-store)\.js|linux/ninep/" js/ | grep -v "vendor/linux-wasm"
```
Expected: **no output**. (Any hit is a missed importer — repoint it to `vendor/linux-wasm/runtime/...` or fix.) Note `js/linux/ctl-mount.js` and `js/linux/ctl-mount.test.js` import only `ctl-device.js`/`ctl-mount.js` — they need no change; confirm they're untouched.

- [ ] **Step 5: Full pc test suite + typecheck**

Run: `bun test js/ && bunx tsc -p jsconfig.json`
Expected: all tests pass (the deleted engine tests are gone; `ctl-bridge.test.js` + `ctl-mount.test.js` remain green); tsc clean.

- [ ] **Step 6: Commit**

```bash
git add js/linux/ctl-bridge.test.js
git rm js/linux/boot.js js/linux/session.js js/linux/nix-cache.js js/linux/nix-closure-store.js js/linux/nix-closure-store.test.js js/linux/nix-store.js js/linux/nix-store.test.js
git rm -r js/linux/ninep
git commit -m "refactor(linux): drop pc's vendored-away engine; keep ctl bridge test (repointed)"
```
(If `git mv` in Step 1 already staged the move, the `git rm` of `ninep/` covers the rest. Verify `git status` shows only the intended deletions + the moved test before committing.)

---

### Task 4: Retire the engine-level dev harnesses

The raw-engine demos are superseded by nix-wasm's node CLI + browser demo. Delete them; keep only app-level Playwright that drives the Linux/Terminal app.

**Files:**
- Delete (engine `.mjs`): `scripts/linux-demo/{applet-sweep,debug,exec,exec-prog,multitty,probe,resize,run,smoke,stress8,threads,wall,writes}.mjs`
- Delete (engine `.html` + dir): `scripts/linux-demo/{ctlvfs,exec-prog,index,multitty,realvfs,stress8,threads,wall}.html`, `scripts/linux-demo/spike-symlink/`
- Delete (the node CLI, now living in nix-wasm): `scripts/linux-demo/node-kernel/`
- Assess + keep-or-repoint (app-level): `scripts/linux-demo/{close-crash,ctl-e2e,survives-close,shoot-newtab-menu}.mjs`
- Update: `scripts/linux-demo/README.md` (drop references to deleted harnesses + the node-kernel pointer)

**Interfaces:** none (dev tooling).

- [ ] **Step 1: Delete the engine harnesses**

```bash
git rm scripts/linux-demo/{applet-sweep,debug,exec,exec-prog,multitty,probe,resize,run,smoke,stress8,threads,wall,writes}.mjs
git rm scripts/linux-demo/{ctlvfs,exec-prog,index,multitty,realvfs,stress8,threads,wall}.html
git rm -r scripts/linux-demo/spike-symlink scripts/linux-demo/node-kernel
```

- [ ] **Step 2: Assess the four app-level harnesses**

For each of `close-crash.mjs`, `ctl-e2e.mjs`, `survives-close.mjs`, `shoot-newtab-menu.mjs`: check what it imports.
```bash
grep -nE "from ['\"]|import\(" scripts/linux-demo/{close-crash,ctl-e2e,survives-close,shoot-newtab-menu}.mjs
```
- If a harness imports a now-deleted engine path (e.g. `js/linux/session.js`, `js/linux/boot.js`, `js/linux/ninep/...`) directly: repoint it to the vendored equivalent (`vendor/linux-wasm/runtime/index.js` / `.../ninep/...`) **if** it still tests the app meaningfully, **or** delete it if it was really an engine harness mislabeled. `close-crash.mjs` imported `makeConsoleSession` from `js/linux/session.js` — repoint to `vendor/linux-wasm/runtime/index.js` (its `makeConsoleSession` export) or retire it if it only exercised the raw session.
- If a harness only drives the running app via Playwright (`page.evaluate(import('/js/app-registry.js'))`, opens the Linux/Terminal window, checks tray/window lifecycle): keep it unchanged.
Report per-file what you did (kept / repointed / deleted) and why.

- [ ] **Step 3: Update `scripts/linux-demo/README.md`**

Remove references to the deleted harnesses and the `node-kernel/` pointer; note that engine-level boot/exec/9P demos now live in the **nix-wasm** repo (`runtime/node/`, `runtime/web/`), and pc's remaining harnesses are app-level only.

- [ ] **Step 4: Confirm nothing under js/ or the kept harnesses references a deleted path**

Run:
```bash
grep -rnE "linux-demo/node-kernel|linux/(boot|session|nix-|ninep)" scripts/linux-demo js/ | grep -v "vendor/linux-wasm" | grep -vE "README"
```
Expected: no output (kept harnesses repointed; READMEs may mention history in prose — those are fine if Step 3 cleaned them).

- [ ] **Step 5: Commit**

```bash
git rm <the deleted files listed above>
git add scripts/linux-demo/README.md
# plus any repointed harness you kept:
git add scripts/linux-demo/<kept-and-repointed>.mjs
git commit -m "chore(linux-demo): retire engine harnesses (now in nix-wasm); keep app-level Playwright"
```

---

### Task 5: Update the living docs

**Files:**
- Modify: `docs/linux.md`
- Modify: `CLAUDE.md` (the App SDK surface index for the Linux app)

**Interfaces:** none (docs).

- [ ] **Step 1: Update `docs/linux.md`** (per `.claude/rules/linux.md`)

In the Architecture / Component reference sections: the 9P request path, the `js/linux/ninep/` modules, boot/session wiring, and the vendored artifacts now describe the **vendored engine** — `js/linux/` is reduced to `kernel-service.js` (thin, boots via `bootNixSystem`) + `ctl-mount.js` (the pc-owned /Ctl device); the engine (boot, 9P server, nix store/cache, kernel host/worker) lives in `vendor/linux-wasm/runtime/`, synced from the **nix-wasm** repo. Update the provenance table to note the JS host is now nix-wasm's `runtime/` package. Bump the **Last updated** line.

- [ ] **Step 2: Update `CLAUDE.md` App SDK surface index**

The entries that point at `js/linux/boot.js`, `js/linux/ninep/`, `js/linux/nix-*.js` (the "Data & events" / linux app SDK lines) should now reference `vendor/linux-wasm/runtime/index.js` as the engine entry, and note `js/linux/` holds only `kernel-service.js` + `ctl-mount.js`. Keep edits minimal and accurate — only the lines that named the moved files.

- [ ] **Step 3: Sanity — no doc references a deleted pc path as current**

Run: `grep -nE "js/linux/(boot|ninep|nix-|session)" docs/linux.md CLAUDE.md`
Expected: matches only in historical/changelog prose, not as "the engine lives at" current-state claims. Fix any stale current-state reference.

- [ ] **Step 4: Commit**

```bash
git add docs/linux.md CLAUDE.md
git commit -m "docs(linux): engine is now vendored from nix-wasm; js/linux is thin glue"
```

---

### Task 6: Verify the Linux app boots to a shell in the desktop (+ screenshots) and open the PR

The acceptance test: the rewired app must boot to a real shell *in the running desktop*, identical to before. Capture before/after screenshots (CLAUDE.md).

**Files:**
- Create: `.screenshots/<branch>/linux-app-boot-before.png` + `.md` sidecar
- Create: `.screenshots/<branch>/linux-app-boot-after.png` + `.md` sidecar

**Interfaces:** none.

- [ ] **Step 1: Capture the BEFORE screenshot (pre-change baseline)**

From a clean checkout of the branch's merge-base (or `git stash` the working changes if needed), start a dev server and drive headless Chromium to boot the Linux app to a shell. Per CLAUDE.md's Playwright notes:
```bash
python3 dev-server.py 8099 &   # no-store + COOP/COEP
```
Playwright script (chromium `--no-sandbox`): navigate `http://localhost:8099/?user=tester&mocknet=1`, then `page.evaluate` → `import('/js/app-registry.js')` and `openApp('linux')` (or open a Terminal window with the Linux shell via `loadAppModule('terminal').then(t => t.openWith({ shell: 'linux' }))`), wait for the terminal body to show a shell prompt (`/[#$]/`), screenshot the `yore-window[app="terminal"]` to `linux-app-boot-before.png`. (If capturing "before" on the merge-base is impractical mid-branch, capture it first thing, before Task 1's sync — note in the sidecar which commit it was taken at.)

- [ ] **Step 2: Capture the AFTER screenshot (current branch HEAD)**

Same procedure on the current HEAD. The terminal should boot to a shell identically. Screenshot to `linux-app-boot-after.png`. Confirm a real prompt appears and a command echoes (type `echo PHASEB_OK` + Enter, see it).

- [ ] **Step 3: Write the sidecars**

For each PNG, write the matching `.md` sidecar (CLAUDE.md template): short title, **Shows**, **Area** (`js/linux/`, `vendor/linux-wasm/runtime/`), **Used in** (PR #, commit), **Captured** date, and the relative `![](./<name>.png)` embed. (Before/after can share one sidecar with an HTML `<table>` if preferred.)

- [ ] **Step 4: Run ALL FOUR pc CI gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test js/`
Expected: all green (zero lint warnings, format clean, tsc clean, all js/ tests pass).

- [ ] **Step 5: Commit the screenshots**

```bash
git add .screenshots/<branch>/
git commit -m "test(linux): verify app boots to a shell after vendoring (before/after screenshots)"
```

- [ ] **Step 6: Open the PR**

```bash
git push -u origin <branch>
gh pr create --base main --title "Vendor the linux-wasm runtime from nix-wasm; thin Linux app" --body-file <body>
```
PR body: summarize the extraction (pc now vendors the engine from nix-wasm; `js/linux/` reduced to `kernel-service.js` + `ctl-mount.js`), link the design spec + nix-wasm PR #5, embed the after screenshot via the `blob/<full-sha>/.screenshots/<branch>/...png?raw=true` form (CLAUDE.md), and note the four gates pass + the app boots to a shell (visually verified). Surface the screenshots to Eric via SendUserFile too.

---

## Self-Review

**Spec coverage** (against `docs/superpowers/specs/2026-06-18-linux-runtime-extraction-design.md` §4 "pc after extraction"):
- "vendor/linux-wasm/runtime/ holds the full engine tree (synced)" → Task 1. ✅
- "js/linux/ shrinks to kernel-service.js (thin) + ctl-mount.js; old engine files deleted" → Tasks 2, 3. ✅
- "kernel-service imports bootNixSystem, passes vfs + baseUrl + onDownload (+onModuleCached); withCtlDevice wraps vfs" → Task 2. ✅
- "engine harnesses removed; only app-level Playwright stays" → Task 4. ✅
- "docs updated: SOURCE.md, docs/linux.md, CLAUDE.md SDK index" → Tasks 1, 5. ✅
- "verify the Linux app boots to a shell in the desktop via Playwright; before/after screenshots" → Task 6. ✅
- "ctl-mount.js + ctl-device.js kept" → Task 3 (kept, untouched). ✅
- "no vendor-smoke in pc (rely on nix-wasm gate + app-level Playwright)" → honored (Task 6 is the integration check; no separate vendor-smoke added). ✅

**Placeholder scan:** Task 4 Step 2 ("assess the four app-level harnesses") is the one judgment step — it can't be fully pre-scripted because each harness's import set determines keep/repoint/delete; the step gives the exact rule + the known case (`close-crash` imported `session.js`). Every other step has concrete commands/code. No "TBD"/"add error handling"/"similar to" placeholders.

**Type/path consistency:** `bootNixSystem({ vfs, baseUrl, onDownload, onModuleCached })` matches the nix-wasm Phase-A API (with the `onModuleCached` passthrough added in nix-wasm `bbc4fd0`). `makeConsoleSession`, `HVC_CONSOLES`, `withCtlDevice` names consistent across Tasks 1–3. The vendored import path `../../vendor/linux-wasm/runtime/index.js` (from `js/linux/`) and `../../vendor/linux-wasm/runtime/ninep/*` (from `js/linux/ctl-bridge.test.js`) are consistent.

**Open items for the reviewer / human:**
1. **Execution timing:** Task 1 syncs from nix-wasm. Ideally run after PR #5 merges (sync from `master`); until then it syncs the branch tip from the local worktree. Confirm whether to execute now (branch tip) or wait for #5's merge.
2. **Task 4 harness assessment** is the only non-mechanical task — the reviewer should confirm the keep/repoint/delete calls per harness.
