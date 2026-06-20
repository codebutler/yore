# linux-wasm Runtime Package (nix-wasm) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the `nix-wasm` repo self-contained: it ships the JavaScript runtime that boots the linux-wasm guest to a root shell in Node (a CLI) and in a browser (an HTML example), with zero dependency on the `pc` repo.

**Architecture:** Relocate pc's already-dependency-injected engine (`boot.js`, the 9P server `ninep/`, the Nix store/cache wiring, the kernel host/worker) into a new `nix-wasm/runtime/` ES-module package. The engine's only host coupling is an injected `vfs` interface; `MemVfs` is the reference implementation. A thin `bootNixSystem({ vfs, baseUrl })` wraps the low-level `bootLinux` and resolves the four build artifacts. Node support comes from web-shims (Worker over `node:worker_threads`, `self`, `fetch` over `file://`) already proven in pc's node-kernel harness (PR #238); the browser demo vendors ghostty-web for a faithful terminal.

**Tech Stack:** Vanilla ES modules (no build step for the engine), `bun test` + `oxlint` + `oxfmt` + `tsc` (checked-JS) as the four CI gates — mirroring pc. Node ≥ 22 for `worker_threads` + shared `WebAssembly.Memory`. ghostty-web vendored via `bun build` (pc's `vendor/build.sh` convention).

## Global Constraints

- **No remote/CDN dependencies at runtime.** The engine and demos load only relative, vendored assets. (Mirrors pc's hard rule.)
- **The engine must stay pc-free.** No import may reference `pc/` paths, `js/vfs`, `js/apps/*`, or any pc desktop module. The only host coupling is the injected `vfs` object.
- **VFS contract** — the subset the 9P server calls: `vfs.stat(path)`, `vfs.list(path)`, `vfs.readBlob(path)`, `vfs.write(path, rec)`, `vfs.mkdir(path)`. `MemVfs` is the reference implementation and test double.
- **Vanilla ES modules, browser-native.** Relative imports only; `new Worker(new URL('./kernel-worker.js', import.meta.url))` style. No bundling of the engine (the Worker entry must be a real sibling file).
- **Four gates green before any PR:** `bun test`, `bun run lint` (oxlint, zero warnings), `bun run format:check` (oxfmt), `bun run typecheck` (tsc against jsconfig). Run all four locally.
- **Execution workspace:** the local `master` is dirty with unrelated Wayland work — create the worktree from **`origin/master`**, in the sibling-dir convention `/home/vbvntv/Code/nix-wasm-worktrees/<branch>`.
- **Naming:** network-visible identifiers use "cb", not "codebutler" (inherited from the moved code; do not rename).
- **`bun:test` import style** for unit tests (co-located `*.test.js`); node-native integration harnesses use `node:test` and run under `node --test` (NOT `bun test`, which ignores `node:test` per-test timeouts).

**Source of truth for the code being moved:** the pc working tree at `/home/vbvntv/Code/pc`. Copy from there. Exact source paths are given per task.

---

### Task 1: Scaffold the `runtime/` package + four gates

**Files:**
- Create: `runtime/package.json`
- Create: `runtime/jsconfig.json`
- Create: `runtime/.oxlintrc.json`
- Create: `runtime/.gitignore`
- Create: `runtime/README.md` (stub — filled in Task 8)

**Interfaces:**
- Produces: the `bun run {test,lint,format,format:check,typecheck}` script names every later task invokes.

- [ ] **Step 1: Create `runtime/package.json`**

```json
{
  "name": "linux-wasm-runtime",
  "version": "0.0.0",
  "type": "module",
  "private": true,
  "description": "JS runtime that boots the linux-wasm guest (kernel host + 9P server + Nix store wiring) in Node and the browser.",
  "license": "GPL-2.0",
  "bin": { "linux-wasm-attach": "./node/attach.mjs" },
  "scripts": {
    "test": "bun test",
    "test:node": "node --test node/",
    "lint": "oxlint .",
    "format": "oxfmt -w .",
    "format:check": "oxfmt --check .",
    "typecheck": "tsc -p jsconfig.json"
  },
  "devDependencies": {
    "oxlint": "^1.0.0",
    "typescript": "^5.6.0"
  }
}
```

(Use the same `oxlint`/`oxfmt`/`typescript` versions pc pins — check `pc/package.json` and match them so lint/format behavior is identical. `oxfmt` ships with `oxlint`; if pc invokes it differently, mirror pc's exact `format` script.)

- [ ] **Step 2: Create `runtime/jsconfig.json`** (checked-JS, same shape as pc's)

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "strict": false,
    "skipLibCheck": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable", "WebWorker"]
  },
  "include": ["**/*.js", "**/*.mjs"],
  "exclude": ["node_modules", "web/vendor"]
}
```

- [ ] **Step 3: Create `runtime/.gitignore`**

```
node_modules/
*.log
```

- [ ] **Step 4: Create `runtime/.oxlintrc.json`** — copy `pc/.oxlintrc.json` verbatim if it exists; otherwise:

```json
{ "$schema": "./node_modules/oxlint/configuration_schema.json", "rules": {} }
```

- [ ] **Step 5: Create `runtime/README.md`** stub

```markdown
# linux-wasm-runtime

JS runtime that boots the linux-wasm guest. See the repo README for usage.
(Filled in by Task 8.)
```

- [ ] **Step 6: Install + verify the gates run on an empty package**

Run: `cd runtime && bun install && bun run lint && bun run format:check && bun run typecheck`
Expected: all succeed (no files to lint yet → pass; tsc finds nothing → pass). `bun test` with no tests prints "0 tests" and exits 0.

- [ ] **Step 7: Commit**

```bash
git add runtime/package.json runtime/jsconfig.json runtime/.gitignore runtime/.oxlintrc.json runtime/README.md
git commit -m "feat(runtime): scaffold linux-wasm-runtime package + CI gates"
```

---

### Task 2: Relocate the engine core + keep unit tests green

Move the 9P server, the Nix store/cache wiring, the kernel host/worker, and `MemVfs` — the pieces with zero pc coupling — and prove their existing unit suites still pass in their new home.

**Files (copy from pc, preserving internal relative imports):**
- Create `runtime/ninep/` ← copy `pc/js/linux/ninep/{protocol.js, server.js, ring.js, transport.js, host-call.js, mem-vfs.js}` and their tests `{protocol.test.js, server.test.js, host-call.test.js, transport.test.js, ctl-bridge.test.js, transport.worker.test.js, transport.worker.fixture.js}`
- Create `runtime/kernel-host.js` ← copy `pc/vendor/linux-wasm/runtime/kernel-host.js`
- Create `runtime/kernel-worker.js` ← copy `pc/vendor/linux-wasm/runtime/kernel-worker.js`
- Create `runtime/nix-cache.js` ← copy `pc/js/linux/nix-cache.js`
- Create `runtime/nix-closure-store.js` ← copy `pc/js/linux/nix-closure-store.js` and its test `nix-closure-store.test.js`
- Create `runtime/nix-store.js` ← copy `pc/js/linux/nix-store.js` and its test `nix-store.test.js`

**Interfaces:**
- Produces: `createNinePServer({ exports, msize })`, `createNinePTransport({ ring, server })`, `Ring.create(slots, msize)` (from `ninep/`); `createNixClosureStore(manifestUrl, opts?)`, `createNixCacheExport(baseUrl)`, `createNixStore(packages?)`; `MemVfs` (from `ninep/mem-vfs.js`).
- Note: `ninep/ctl-bridge.test.js` tests the ctl-device bridge. The ctl-device backend itself stays in pc. If this test imports a pc path, **do not move it** — leave `ctl-bridge.test.js` in pc (it belongs to pc's `ctl-mount.js`). Check its imports in Step 2.

- [ ] **Step 1: Copy the files**

```bash
mkdir -p runtime/ninep
cp /home/vbvntv/Code/pc/js/linux/ninep/{protocol,server,ring,transport,host-call,mem-vfs}.js runtime/ninep/
cp /home/vbvntv/Code/pc/js/linux/ninep/{protocol,server,host-call,transport,transport.worker}.test.js runtime/ninep/
cp /home/vbvntv/Code/pc/js/linux/ninep/transport.worker.fixture.js runtime/ninep/
cp /home/vbvntv/Code/pc/vendor/linux-wasm/runtime/kernel-host.js runtime/kernel-host.js
cp /home/vbvntv/Code/pc/vendor/linux-wasm/runtime/kernel-worker.js runtime/kernel-worker.js
cp /home/vbvntv/Code/pc/js/linux/nix-cache.js runtime/nix-cache.js
cp /home/vbvntv/Code/pc/js/linux/nix-closure-store.js runtime/nix-closure-store.js
cp /home/vbvntv/Code/pc/js/linux/nix-closure-store.test.js runtime/nix-closure-store.test.js
cp /home/vbvntv/Code/pc/js/linux/nix-store.js runtime/nix-store.js
cp /home/vbvntv/Code/pc/js/linux/nix-store.test.js runtime/nix-store.test.js
```

- [ ] **Step 2: Audit imports for pc coupling**

Run: `grep -rnE "from ['\"]" runtime/ninep/*.js runtime/nix-*.js runtime/kernel-*.js | grep -vE "from ['\"]\./" | grep -vE "bun:test"`
Expected: **no output** (every non-test import is relative within `runtime/`, and the only bare import is `bun:test` in test files). If any file imports a pc path (`../vfs`, `../ctl-mount`, etc.), that file is mis-classified — stop and re-evaluate against the spec boundary. `ctl-bridge.test.js` is expected to couple to ctl → it was deliberately NOT copied in Step 1; confirm it's absent.

- [ ] **Step 3: Run the unit suites**

Run: `cd runtime && bun test`
Expected: PASS — the protocol, server, ring, host-call, transport, transport.worker, nix-closure-store, and nix-store suites all green. The counts should match what they were in pc (cross-check by running `bun test js/linux/ninep js/linux/nix-closure-store.test.js js/linux/nix-store.test.js` in pc and comparing pass counts).

- [ ] **Step 4: Run the other three gates**

Run: `bun run lint && bun run format:check && bun run typecheck`
Expected: all pass. If oxfmt reports drift (pc and the fresh package may differ on a setting), run `bun run format` once to normalize, re-inspect the diff is whitespace-only, and continue.

- [ ] **Step 5: Commit**

```bash
git add runtime/ninep runtime/kernel-host.js runtime/kernel-worker.js runtime/nix-cache.js runtime/nix-closure-store.js runtime/nix-closure-store.test.js runtime/nix-store.js runtime/nix-store.test.js
git commit -m "feat(runtime): relocate 9P server, nix store/cache, kernel host+worker (unit tests green)"
```

---

### Task 3: Port the Node web-shims + clear the worker-bridge gate

The engine targets the browser (`Worker`, `self`, `fetch`). These shims let it run under Node. The worker-bridge test is THE gate — it proves a shared `WebAssembly.Memory` posted into a `node:worker_threads` worker is read back on the main thread (the mechanism the kernel host depends on).

**Files (copy from pc's node-kernel harness):**
- Create `runtime/node/web-shims.mjs` ← `pc/scripts/linux-demo/node-kernel/web-shims.mjs`
- Create `runtime/node/worker-bootstrap.mjs` ← `.../worker-bootstrap.mjs`
- Create `runtime/node/echo-fixture.worker.mjs` ← `.../echo-fixture.worker.mjs`
- Create `runtime/node/worker-bridge.test.mjs` ← `.../worker-bridge.test.mjs`
- Create `runtime/node/web-shims.test.mjs` ← `.../web-shims.test.mjs`

**Interfaces:**
- Produces: `installWebShims()` (sets `globalThis.Worker` + `fetch` over `file://`), `terminateAllWorkers()` (Promise that terminates all live worker_threads), from `node/web-shims.mjs`. `worker-bootstrap.mjs` is the per-worker entry that installs the `self` shim then `import()`s the real worker URL.

- [ ] **Step 1: Copy the five files**

```bash
mkdir -p runtime/node
cp /home/vbvntv/Code/pc/scripts/linux-demo/node-kernel/{web-shims.mjs,worker-bootstrap.mjs,echo-fixture.worker.mjs,worker-bridge.test.mjs,web-shims.test.mjs} runtime/node/
```

- [ ] **Step 2: Fix any path assumptions**

These files are self-contained (shim infra; no engine imports). `grep -n "linux-demo\|js/linux\|vendor/linux-wasm" runtime/node/*.mjs` — expected **no output**. If `web-shims.test.mjs` resolves a fixture path relative to its old location, repoint it to `./`.

- [ ] **Step 3: Run the gate**

Run: `cd runtime && node --test node/worker-bridge.test.mjs`
Expected: PASS — the test boots `echo-fixture.worker.mjs` over `worker-bootstrap.mjs`, posts a shared `WebAssembly.Memory`, writes `0xbeef` worker-side, and reads it back on the main thread.

- [ ] **Step 4: Run the web-shims unit test**

Run: `node --test node/web-shims.test.mjs`
Expected: PASS (file:// fetch reads bytes/json and 404s a missing file; `terminateAllWorkers` resolves).

- [ ] **Step 5: Verify the four gates still pass** (these `.mjs` use `node:test`, so they're excluded from `bun test` — confirm `bun test` does NOT pick them up)

Run: `bun test 2>&1 | tail -3 && bun run lint && bun run typecheck`
Expected: `bun test` count unchanged from Task 2 (the `node/` `.mjs` files are not collected because they import `node:test`, not `bun:test`); lint + typecheck pass over the new files.

- [ ] **Step 6: Commit**

```bash
git add runtime/node/web-shims.mjs runtime/node/worker-bootstrap.mjs runtime/node/echo-fixture.worker.mjs runtime/node/worker-bridge.test.mjs runtime/node/web-shims.test.mjs
git commit -m "feat(runtime): port Node web-shims; clear shared-Memory worker-bridge gate"
```

---

### Task 4: Port `boot.js` + `session.js`, add `index.js` barrel + `bootNixSystem`

Relocate the boot orchestrator (dropping its pc-only `ctl` wiring and vendor-relative URL defaults), extract `makeConsoleSession`, and add the public API barrel including the high-level `bootNixSystem`.

**Files:**
- Create `runtime/boot.js` ← adapted from `pc/js/linux/boot.js`
- Create `runtime/session.js` ← `makeConsoleSession` extracted from `pc/js/linux/session.js`
- Create `runtime/boot-nix-system.js` (new — the high-level wrapper)
- Create `runtime/index.js` (new — the public barrel)
- Create `runtime/boot.test.mjs` (new — node integration boot test, uses the shims)

**Interfaces:**
- Consumes: `linux` (`./kernel-host.js`), `Ring`/`createNinePServer`/`createNinePTransport` (`./ninep/`), `createNixClosureStore`/`createNixCacheExport` (Task 2), `installWebShims` (Task 3, for the node boot test only).
- Produces (exported from `index.js`):
  - `bootLinux(opts) → Promise<handle>` where `handle = { consoleCount, console(vt) → { write, onData, resize, reset }, kill() }`. **`opts.vmlinuxUrl` and `opts.initrdUrl` are now REQUIRED** (no vendor default). `opts` keys: `vfs, variant?, vmlinuxUrl, initrdUrl, cmdline?, consoleCount?, onLog?, nixStore?, nixCache?, onModuleCached?`. **No `ctl` key** (removed).
  - `bootNixSystem({ vfs, baseUrl, onDownload?, consoleCount?, cmdline?, onLog? }) → Promise<handle>`.
  - `makeConsoleSession(console, hooks?)`.
  - `createNixClosureStore`, `createNixCacheExport`, `createNixStore`, `MemVfs`, `HVC_CONSOLES`, `DEFAULT_CMDLINE`.

- [ ] **Step 1: Copy and adapt `boot.js`**

```bash
cp /home/vbvntv/Code/pc/js/linux/boot.js runtime/boot.js
```

Then make exactly these edits to `runtime/boot.js`:

1. **Repoint the kernel-host import** (was `../../vendor/linux-wasm/runtime/kernel-host.js`):
```js
import { linux } from "./kernel-host.js";
```
2. **Remove the ctl import** — delete the line `import { withCtlDevice } from "./ctl-mount.js";`.
3. **Remove ctl wrapping** — replace the first line of `bootLinux`'s body:
```js
// BEFORE:
const vfs = opts.ctl ? withCtlDevice(opts.vfs, opts.ctl) : opts.vfs;
// AFTER:
const vfs = opts.vfs;
```
4. **Drop the vendor URL defaults** — replace:
```js
// BEFORE:
const base = new URL("../../vendor/linux-wasm/", import.meta.url);
const vmlinuxUrl = opts.vmlinuxUrl || new URL("vmlinux.wasm", base).href;
const initrdUrl = opts.initrdUrl || new URL("initramfs.cpio.gz", base).href;
// AFTER:
const vmlinuxUrl = opts.vmlinuxUrl;
const initrdUrl = opts.initrdUrl;
if (!vmlinuxUrl || !initrdUrl) {
  throw new Error("bootLinux: vmlinuxUrl and initrdUrl are required");
}
```
5. **Repoint the worker URL** — replace:
```js
// BEFORE:
const workerUrl = new URL("../../vendor/linux-wasm/runtime/kernel-worker.js", import.meta.url);
// AFTER:
const workerUrl = new URL("./kernel-worker.js", import.meta.url);
```
6. **Update the `@param` JSDoc** for `bootLinux`: remove the `ctl?` line, and mark `vmlinuxUrl`/`initrdUrl` as required (drop "default: the vendored artifact").

- [ ] **Step 2: Verify boot.js has no remaining pc coupling**

Run: `grep -nE "ctl-mount|vendor/linux-wasm|\.\./vfs|withCtlDevice" runtime/boot.js`
Expected: **no output**.

- [ ] **Step 3: Extract `makeConsoleSession` into `runtime/session.js`**

Open `pc/js/linux/session.js`. Copy **only** the `makeConsoleSession` function (and any module-local helpers/constants it uses — e.g. the `TextEncoder`/`TextDecoder` instances). Do **not** copy `openLinuxSession` or `import * as vfs from "../vfs/index.js"`. Write `runtime/session.js`:

```js
// session.js — wrap one hvc console handle (from bootLinux().console(vt)) with
// convenience session behaviors (line buffering, hangup, hooks). Generic: no
// VFS dependency. The pc Terminal app and the node CLI both layer on this.

// <paste the makeConsoleSession body here, verbatim from pc, minus any vfs use>
export function makeConsoleSession(con, hooks = {}) {
  // ... (exact body from pc/js/linux/session.js)
}
```

Verify: `grep -n "vfs\|openLinuxSession\|bootLinux" runtime/session.js` → no output (the engine `session.js` neither imports vfs nor boots).

- [ ] **Step 4: Write `runtime/boot-nix-system.js`**

```js
// boot-nix-system.js — the high-level boot every consumer uses. Resolves the
// four nix-wasm build artifacts under a single baseUrl, wires the read-only
// /nix closure store + /nix-cache binary cache, then boots. Returns the same
// handle as bootLinux.
//
// Artifact layout under baseUrl (nix-wasm's build-output contract):
//   vmlinux.wasm  initramfs.cpio.gz  store.json  nix-cache/
import { bootLinux } from "./boot.js";
import { createNixClosureStore } from "./nix-closure-store.js";
import { createNixCacheExport } from "./nix-cache.js";

/**
 * @param {{
 *   vfs: any,
 *   baseUrl: string|URL,              // dir holding the 4 artifacts (trailing slash optional)
 *   onDownload?: (ev: any) => void,   // lazy-blob fetch progress from the closure store
 *   consoleCount?: number,
 *   cmdline?: string,
 *   onLog?: (text: string) => void,
 *   nix?: boolean,                    // default true; false → busybox-only, no /nix
 * }} opts
 * @returns {Promise<import('./boot.js').BootHandle>}
 */
export async function bootNixSystem(opts) {
  const base = new URL(
    String(opts.baseUrl).endsWith("/") ? String(opts.baseUrl) : String(opts.baseUrl) + "/",
    // absolute baseUrl is used as-is; this resolves relative ones against cwd-style callers
    "file:///",
  );
  const u = (p) => new URL(p, base).href;
  const useNix = opts.nix !== false;
  return bootLinux({
    vfs: opts.vfs,
    vmlinuxUrl: u("vmlinux.wasm"),
    initrdUrl: u("initramfs.cpio.gz"),
    consoleCount: opts.consoleCount,
    cmdline: opts.cmdline,
    onLog: opts.onLog,
    nixStore: useNix
      ? await createNixClosureStore(u("store.json"), { onProgress: opts.onDownload })
      : undefined,
    nixCache: useNix ? createNixCacheExport(u("nix-cache")) : undefined,
  });
}
```

NOTE on `baseUrl` resolution: when callers pass an absolute URL (`http://…`, `file:///abs/path/`), `new URL(absolute, "file:///")` returns the absolute URL unchanged — correct for the browser (`http(s)://…/vendor/linux-wasm/`) and Node (`file:///…/vendor/linux-wasm/`). Verify in Task 5's boot against a real `file://` path. If a caller passes a *relative* baseUrl, document that absolute is required (the demos and pc always pass absolute).

- [ ] **Step 5: Write `runtime/index.js` barrel**

```js
// index.js — public API of the linux-wasm runtime.
export { bootLinux, HVC_CONSOLES, DEFAULT_CMDLINE } from "./boot.js";
export { bootNixSystem } from "./boot-nix-system.js";
export { makeConsoleSession } from "./session.js";
export { createNixClosureStore } from "./nix-closure-store.js";
export { createNixCacheExport } from "./nix-cache.js";
export { createNixStore } from "./nix-store.js";
export { MemVfs } from "./ninep/mem-vfs.js";
```

(Confirm `mem-vfs.js` exports `MemVfs` — `grep -n "export" runtime/ninep/mem-vfs.js`. If it exports a factory under a different name, export that name and note it in `index.js`.)

- [ ] **Step 6: Write the node boot integration test `runtime/boot.test.mjs`**

```js
// boot.test.mjs — boots the real guest to a shell from Node using the shims,
// MemVfs, and the high-level bootNixSystem. node:test (NOT bun test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { installWebShims, terminateAllWorkers } from "./node/web-shims.mjs";
import { bootNixSystem } from "./index.js";
import { MemVfs } from "./ninep/mem-vfs.js";

const ARTIFACTS = new URL("../result/", import.meta.url); // nix-wasm build output (see note)

test("boots busybox to a shell prompt from Node", { timeout: 120000 }, async () => {
  installWebShims();
  const vfs = MemVfs.from({ Home: {} });
  const handle = await bootNixSystem({
    vfs,
    baseUrl: ARTIFACTS.href,
    nix: false, // busybox-only: fast, no /nix closure needed for the smoke
  });
  let out = "";
  handle.console(0).onData((b) => (out += new TextDecoder().decode(b)));
  // wait up to 90s for a shell prompt
  const t0 = Date.now();
  while (Date.now() - t0 < 90000 && !/[#$]\s*$/.test(out.trimEnd())) {
    if (/panic/i.test(out)) throw new Error("KERNEL_PANIC:\n" + out);
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.match(out, /[#$]\s*$/, "expected a shell prompt");
  handle.console(0).write("echo NIXWASM_OK\n");
  const t1 = Date.now();
  while (Date.now() - t1 < 10000 && !/NIXWASM_OK/.test(out)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.match(out, /NIXWASM_OK/);
  handle.kill();
  await terminateAllWorkers();
});
```

**Artifact source note:** the test needs the four binary artifacts. They are NOT committed to nix-wasm (they're Nix build outputs). For the test, point `ARTIFACTS` at a local copy. The simplest reliable source during development is pc's vendored set: `const ARTIFACTS = new URL("file:///home/vbvntv/Code/pc/vendor/linux-wasm/");`. Document in the test header that CI provides artifacts via `nix build .#vmlinux .#wasm-initramfs .#wasm-store-manifest` into `./result/` (or a known dir), and that the hard-coded pc path is a local-dev convenience to be replaced with the CI artifact path. Confirm with the reviewer which path CI will use.

- [ ] **Step 7: Run the boot test**

Run: `cd runtime && node --test boot.test.mjs`
Expected: PASS within ~10–30s (busybox boot). If it hangs at compile, confirm `ARTIFACTS` resolves to real files (`vmlinux.wasm` exists at that base).

- [ ] **Step 8: Run all four gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all pass. `bun test` count unchanged (boot.test.mjs is `node:test`, not collected).

- [ ] **Step 9: Commit**

```bash
git add runtime/boot.js runtime/session.js runtime/boot-nix-system.js runtime/index.js runtime/boot.test.mjs
git commit -m "feat(runtime): port boot.js (no ctl/vendor defaults), add bootNixSystem + index barrel + node boot test"
```

---

### Task 5: Port the Node CLI — `attach` (interactive) + `smoke` (full nix boot)

Promote pc's node-kernel CLI: an interactive raw-tty REPL and a headless smoke that boots a **full nix system** and runs assertions. These are the self-containment proof for Node.

**Files:**
- Create `runtime/node/boot-node.mjs` ← adapted from `pc/scripts/linux-demo/node-kernel/boot-node.mjs`
- Create `runtime/node/attach.mjs` ← adapted from `.../attach.mjs`
- Create `runtime/node/smoke.mjs` ← adapted from `.../smoke-node.mjs`
- Create `runtime/node/boot-mvp.test.mjs` ← adapted from `.../boot-mvp.test.mjs`

**Interfaces:**
- Consumes: `bootNixSystem`, `MemVfs` (`../index.js`), `installWebShims`/`terminateAllWorkers` (`./web-shims.mjs`).
- Produces: `bootNode(opts?) → session` with `{ handle, consoleCount, console(n), snapshot(n), send(s,n), waitForOutput(re,ms,n), waitForPrompt(ms,n), kill() }` (the expect API).

- [ ] **Step 1: Copy the four files**

```bash
cp /home/vbvntv/Code/pc/scripts/linux-demo/node-kernel/boot-node.mjs runtime/node/boot-node.mjs
cp /home/vbvntv/Code/pc/scripts/linux-demo/node-kernel/attach.mjs runtime/node/attach.mjs
cp /home/vbvntv/Code/pc/scripts/linux-demo/node-kernel/smoke-node.mjs runtime/node/smoke.mjs
cp /home/vbvntv/Code/pc/scripts/linux-demo/node-kernel/boot-mvp.test.mjs runtime/node/boot-mvp.test.mjs
```

- [ ] **Step 2: Adapt `boot-node.mjs` to the package API**

The pc version imports `bootLinux` + `createNix*` directly and re-does the wiring. Replace that with `bootNixSystem`. Edit `runtime/node/boot-node.mjs`:

```js
// boot-node.mjs — boot the linux-wasm guest to a shell from Node, returning a
// session with raw consoles + an expect API (send/waitForOutput/waitForPrompt).
import { terminateAllWorkers } from "./web-shims.mjs";
import { bootNixSystem } from "../index.js";
import { MemVfs } from "../ninep/mem-vfs.js";

// Artifacts: default to the env var, else a conventional local path. CI sets
// LINUX_WASM_ARTIFACTS to the `nix build` output dir.
const ARTIFACTS =
  process.env.LINUX_WASM_ARTIFACTS ||
  "file:///home/vbvntv/Code/pc/vendor/linux-wasm/"; // local-dev fallback
const dec = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function bootNode(opts = {}) {
  const vfs = opts.vfs || MemVfs.from(opts.seed || { Home: {} });
  const handle = await bootNixSystem({
    vfs,
    baseUrl: opts.baseUrl || ARTIFACTS,
    nix: opts.nix !== false,
    consoleCount: opts.consoleCount,
    cmdline: opts.cmdline,
    onLog: opts.onLog,
  });
  // ... (keep the rest of pc's boot-node.mjs verbatim: the transcripts Map,
  //      tap(), and the returned { handle, consoleCount, console, snapshot,
  //      send, waitForOutput, waitForPrompt, kill } object — unchanged)
}
```

Keep the `web-shims` import side-effect: `attach.mjs`/`smoke.mjs` call `installWebShims()` at startup (confirm pc's entry did this; if `installWebShims` lived in boot-node, preserve it). Verify the `kill()` still does `handle.kill(); terminateAllWorkers();`.

- [ ] **Step 3: Repoint `attach.mjs` + `smoke.mjs` imports**

In both, change any `./boot-node.mjs` import to stay `./boot-node.mjs` (same dir — no change), and any `../../../js/linux` or `vendor/linux-wasm` reference to the package equivalents. `grep -nE "js/linux|vendor/linux-wasm|node-kernel" runtime/node/{attach,smoke}.mjs` → after fixes, only the `ARTIFACTS` fallback path should mention a pc path. Ensure `installWebShims()` is called before the first boot in each entry.

- [ ] **Step 4: Run the smoke (full nix boot)**

Run: `cd runtime && LINUX_WASM_ARTIFACTS=file:///home/vbvntv/Code/pc/vendor/linux-wasm/ node node/smoke.mjs`
Expected: exit code 0, all 8 checks pass (boots nix system, `nix --version`, etc.). This is slower (~7–10s+ for the nix path). If a check fails on a missing tool, confirm `store.json` + `nix-cache/` exist under the artifacts base.

- [ ] **Step 5: Run the mvp boot test**

Run: `node --test node/boot-mvp.test.mjs`
Expected: PASS.

- [ ] **Step 6: Smoke the interactive attach (non-interactive check)**

Run: `echo "" | LINUX_WASM_ARTIFACTS=file:///home/vbvntv/Code/pc/vendor/linux-wasm/ timeout 60 node node/attach.mjs --boot-only 2>&1 | tail -5` (if `attach.mjs` lacks a `--boot-only`, instead just confirm it imports + starts booting without throwing for ~10s, then Ctrl-C). The goal is only to confirm it wires up; full interactivity is verified by hand.
Expected: boot log appears, no import/throw errors.

- [ ] **Step 7: Four gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add runtime/node/boot-node.mjs runtime/node/attach.mjs runtime/node/smoke.mjs runtime/node/boot-mvp.test.mjs
git commit -m "feat(runtime): port Node CLI (attach REPL + full-nix smoke + expect API)"
```

---

### Task 6: Browser example with vendored ghostty-web

A standalone HTML page that boots the guest and renders its console through ghostty-web — the browser self-containment proof, mirroring pc's Terminal renderer.

**Files:**
- Create `runtime/web/vendor/ghostty/` — vendored ghostty-web (mirror pc's `vendor/ghostty/`)
- Create `runtime/web/vendor/build.json`, `runtime/web/vendor/entry.mjs` (ghostty), `runtime/web/vendor/build.sh` (or reuse a minimal bun build)
- Create `runtime/web/index.html`
- Create `runtime/web/main.js`
- Create `runtime/web/serve.mjs` (a no-store, cross-origin-isolated dev server — COOP/COEP for SharedArrayBuffer)

**Interfaces:**
- Consumes: `bootNixSystem`, `MemVfs` (from `../index.js`); ghostty `init`, `Terminal`, `FitAddon` (from `./vendor/ghostty/ghostty.mjs`).

- [ ] **Step 1: Vendor ghostty-web**

Mirror pc's convention. Simplest faithful path: copy pc's already-built bundle, then document reproduction.

```bash
mkdir -p runtime/web/vendor/ghostty
cp /home/vbvntv/Code/pc/vendor/ghostty/{ghostty.mjs,entry.mjs,LICENSE,build.json,SOURCE.md} runtime/web/vendor/ghostty/
```

Add `runtime/web/vendor/README.md` documenting that ghostty-web is vendored from the `ghostty-web` npm package (pin recorded in `ghostty/SOURCE.md`) and rebuilt with `bun build` per pc's `vendor/build.sh` convention; to refresh, re-run that build and copy the output here. (Reproducing pc's full `vendor/build.sh` in nix-wasm is out of scope for this task — the checked-in bundle is the artifact, same as the binary artifacts.)

- [ ] **Step 2: Write `runtime/web/index.html`**

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>linux-wasm — browser demo</title>
    <style>
      html, body { margin: 0; height: 100%; background: #000; }
      #term { width: 100vw; height: 100vh; }
      #status { position: fixed; top: 4px; left: 8px; color: #6f6; font: 12px monospace; }
    </style>
  </head>
  <body>
    <div id="status">booting…</div>
    <div id="term"></div>
    <script type="module" src="./main.js"></script>
  </body>
</html>
```

- [ ] **Step 3: Write `runtime/web/main.js`**

```js
import { init, Terminal, FitAddon } from "./vendor/ghostty/ghostty.mjs";
import { bootNixSystem, MemVfs } from "../index.js";

const status = document.getElementById("status");
const enc = new TextEncoder();

async function boot() {
  await init();
  const term = new Terminal();
  const fit = new FitAddon();
  term.loadAddon?.(fit);
  term.open(document.getElementById("term"));
  fit.fit?.();

  const vfs = MemVfs.from({ Home: {} });
  // Artifacts served from the same origin as this page (place/symlink the four
  // build artifacts next to index.html, or serve them from ./artifacts/).
  const baseUrl = new URL("./artifacts/", document.baseURI).href;
  const handle = await bootNixSystem({ vfs, baseUrl, nix: true });

  const con = handle.console(0);
  con.onData((bytes) => term.write(bytes));
  term.onData((data) => con.write(typeof data === "string" ? enc.encode(data) : data));
  const sync = () => con.resize(term.cols, term.rows);
  fit.onResize?.(sync); window.addEventListener("resize", () => { fit.fit?.(); sync(); });
  sync();
  status.remove();
}

boot().catch((e) => { status.textContent = "boot failed: " + e.message; console.error(e); });
```

(If ghostty's `Terminal` API differs from pc's usage, cross-check `pc/js/apps/terminal/renderer-ghostty.js` for the exact `init`/`new Terminal`/`write`/`onData`/`FitAddon` calls and match them.)

- [ ] **Step 4: Write `runtime/web/serve.mjs`** (cross-origin-isolated static server)

```js
// serve.mjs — minimal no-store, cross-origin-isolated static server for the
// browser demo. COOP/COEP enable SharedArrayBuffer (the kernel needs it).
// Usage: node web/serve.mjs [port]  (serves runtime/web + ../ for ../index.js)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url)); // runtime/ root
const PORT = Number(process.argv[2] || 8090);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".wasm": "application/wasm", ".json": "application/json", ".gz": "application/gzip", ".css": "text/css" };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  let p = normalize(decodeURIComponent(url.pathname));
  if (p === "/" || p === "") p = "/web/index.html";
  const file = ROOT + p.replace(/^\/+/, "");
  try {
    const buf = await readFile(file);
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] || "application/octet-stream",
      "cache-control": "no-store",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    });
    res.end(buf);
  } catch {
    res.writeHead(404, { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
    res.end("not found");
  }
}).listen(PORT, () => console.log(`linux-wasm demo: http://localhost:${PORT}/web/`));
```

Document in `web/index.html`'s sibling README (or main.js header) that the four artifacts must be reachable at `web/artifacts/` (symlink to a `nix build` output or pc's vendor dir): `ln -s /home/vbvntv/Code/pc/vendor/linux-wasm runtime/web/artifacts`.

- [ ] **Step 5: Verify the demo boots in a real browser (headless Playwright)**

```bash
cd runtime/web && ln -sfn /home/vbvntv/Code/pc/vendor/linux-wasm artifacts && cd /home/vbvntv/Code/pc/.. 
# from runtime/: start server in background
( cd runtime && node web/serve.mjs 8090 & )
# drive headless chromium (install once: bunx playwright install chromium)
```

Write a throwaway check `runtime/web/_smoke.mjs` (Playwright) that loads `http://localhost:8090/web/`, waits up to 60s for the terminal text to contain a shell prompt (`/[#$]/`), types `echo WEB_OK\n`, and asserts `WEB_OK` appears. Launch chromium with `--no-sandbox`. Run it; expect PASS. Capture a screenshot to `runtime/web/_demo.png` for the PR. (This `_smoke.mjs` is a verification aid — keep it if useful as `web/smoke.mjs`, or delete after confirming; if kept, exclude from gates or make it lint-clean.)

Expected: the page boots to a prompt and echoes `WEB_OK`; screenshot shows a rendered terminal.

- [ ] **Step 6: Four gates**

Run: `cd runtime && bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all pass. Ensure `web/vendor/` is excluded from lint/format/tsc (it's vendored) — add it to `.oxlintrc.json` ignore + jsconfig `exclude` if oxlint/tsc complain about the ghostty bundle.

- [ ] **Step 7: Commit**

```bash
git add runtime/web/index.html runtime/web/main.js runtime/web/serve.mjs runtime/web/vendor
# include web/smoke.mjs + _demo.png only if keeping them
git commit -m "feat(runtime): browser demo (vendored ghostty-web terminal + COI dev server)"
```

---

### Task 7: `sync-to-pc.sh` — copy the engine subset into pc's vendor tree

The script pc uses to refresh its vendored engine, with provenance stamping.

**Files:**
- Create `runtime/sync-to-pc.sh`

**Interfaces:**
- Produces: `sync-to-pc.sh <pc-repo-path>` copies the engine subset into `<pc>/vendor/linux-wasm/runtime/` and stamps the source commit SHA into `<pc>/vendor/linux-wasm/SOURCE.md`.

- [ ] **Step 1: Write `runtime/sync-to-pc.sh`**

```bash
#!/usr/bin/env bash
# sync-to-pc.sh — copy the linux-wasm-runtime ENGINE subset into pc's vendor
# tree. Excludes node/, web/, tests, package config (pc consumes the engine,
# not the dev harnesses). Stamps the source commit into pc's SOURCE.md.
#
# Usage: runtime/sync-to-pc.sh /path/to/pc
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"          # nix-wasm/runtime
PC="${1:?usage: sync-to-pc.sh <pc-repo-path>}"
DEST="$PC/vendor/linux-wasm/runtime"
SHA="$(git -C "$SRC" rev-parse --short HEAD)"
DATE="$(date -u +%Y-%m-%d)"

rm -rf "$DEST"
mkdir -p "$DEST/ninep"
# Engine files only:
cp "$SRC"/{index.js,boot.js,boot-nix-system.js,session.js,nix-cache.js,nix-closure-store.js,nix-store.js,kernel-host.js,kernel-worker.js} "$DEST/"
cp "$SRC"/ninep/{protocol.js,server.js,ring.js,transport.js,host-call.js,mem-vfs.js} "$DEST/ninep/"

# Provenance stamp into pc's SOURCE.md (idempotent: replace the marker line).
MARK="<!-- runtime-sync -->"
LINE="$MARK Engine synced from nix-wasm@$SHA on $DATE."
SRCMD="$PC/vendor/linux-wasm/SOURCE.md"
if grep -q "$MARK" "$SRCMD" 2>/dev/null; then
  # portable in-place replace
  tmp="$(mktemp)"; sed "s|^$MARK.*|$LINE|" "$SRCMD" > "$tmp" && mv "$tmp" "$SRCMD"
else
  printf '\n%s\n' "$LINE" >> "$SRCMD"
fi
echo "synced engine → $DEST (nix-wasm@$SHA)"
```

- [ ] **Step 2: `chmod +x` + dry-run into a temp dir**

```bash
chmod +x runtime/sync-to-pc.sh
mkdir -p /tmp/pc-sync-test/vendor/linux-wasm && echo "# SOURCE" > /tmp/pc-sync-test/vendor/linux-wasm/SOURCE.md
runtime/sync-to-pc.sh /tmp/pc-sync-test
```

- [ ] **Step 3: Assert the right subset landed (and the harnesses did NOT)**

```bash
ls /tmp/pc-sync-test/vendor/linux-wasm/runtime         # → index.js boot.js ... ninep/  (NO node/ web/)
test ! -e /tmp/pc-sync-test/vendor/linux-wasm/runtime/node
test ! -e /tmp/pc-sync-test/vendor/linux-wasm/runtime/web
ls /tmp/pc-sync-test/vendor/linux-wasm/runtime/*.test.js 2>/dev/null && echo "FAIL: tests leaked" || echo "ok: no tests"
grep "runtime-sync" /tmp/pc-sync-test/vendor/linux-wasm/SOURCE.md   # provenance stamped
```
Expected: engine files + `ninep/` present; no `node/`, `web/`, or `*.test.js`; SOURCE.md stamped.

- [ ] **Step 4: Verify the synced tree has no dangling imports**

```bash
grep -rnE "from ['\"]" /tmp/pc-sync-test/vendor/linux-wasm/runtime --include=*.js | grep -vE "from ['\"]\./" | grep -vE "bun:test" || echo "ok: all imports self-relative"
```
Expected: `ok` (the synced engine imports only siblings; `bun:test` only appears in the un-synced tests).

- [ ] **Step 5: Commit**

```bash
git add runtime/sync-to-pc.sh
git commit -m "feat(runtime): add sync-to-pc.sh (engine subset + provenance stamp)"
```

---

### Task 8: Docs — README + CLAUDE.md describe the runtime package

**Files:**
- Modify: `README.md` (nix-wasm root)
- Modify: `CLAUDE.md` (nix-wasm root)
- Modify: `runtime/README.md` (fill the stub)

**Interfaces:** none (docs).

- [ ] **Step 1: Fill `runtime/README.md`**

Document: the package's purpose; the public API (`bootNixSystem`, `bootLinux`, the building blocks, the VFS contract); how to run the node CLI (`LINUX_WASM_ARTIFACTS=… node node/attach.mjs`, `node node/smoke.mjs`); how to run the browser demo (`node web/serve.mjs`, symlink artifacts); the four gates; and `sync-to-pc.sh`. Use the exact signatures from Task 4's Interfaces block.

- [ ] **Step 2: Update root `README.md`**

Add a "## Runtime (Node + browser)" section pointing at `runtime/`, summarizing that nix-wasm now both *builds* the guest and *runs* it (Node CLI + browser demo), and that pc vendors `runtime/` via `runtime/sync-to-pc.sh`. (Supersede/extend the node-harness section added in nix-wasm#4 — that referenced pc's harness; now the harness lives here.)

- [ ] **Step 3: Update `CLAUDE.md`**

Under the build/test section, replace the "boot-test via pc's node-kernel harness" subsection (added in nix-wasm#4) with the in-repo equivalent: `bun test runtime/`, `node --test runtime/node/`, `node runtime/node/smoke.mjs`, the browser demo, and the four-gate rule for `runtime/`. Note the artifacts come from `nix build` and are pointed at via `LINUX_WASM_ARTIFACTS` / the web `artifacts/` symlink.

- [ ] **Step 4: Verify gates + a fresh read**

Run: `cd runtime && bun run format:check && bun run lint`
Expected: pass (markdown isn't linted, but ensure no stray code files). Re-read all three docs for accuracy against the shipped API.

- [ ] **Step 5: Commit**

```bash
git add README.md CLAUDE.md runtime/README.md
git commit -m "docs(runtime): document the runtime package (node CLI, browser demo, sync-to-pc)"
```

---

## Self-Review

**Spec coverage:**
- "nix-wasm self-contained in Node" → Tasks 3, 5 (shims, CLI, smoke). ✅
- "and a browser example" → Task 6 (ghostty demo). ✅
- "package exports bootNixSystem + low-level" → Task 4. ✅
- "engine = boot/9P/nix/host/worker/mem-vfs moves" → Tasks 2, 4. ✅
- "makeConsoleSession moves, openLinuxSession dropped" → Task 4 Step 3. ✅
- "drop ctl from boot.js (pc keeps ctl-mount)" → Task 4 Step 1. ✅
- "VFS contract documented; MemVfs reference" → Global Constraints + Task 8. ✅
- "vendor ghostty like pc" → Task 6. ✅
- "sync-to-pc mechanism + provenance" → Task 7. ✅
- "four gates adopted in nix-wasm" → Task 1 + every task's gate step. ✅
- "engine unit tests run in nix-wasm" → Task 2. ✅
- Deferred to the **pc plan** (not this one): vendoring the synced tree into pc, rewriting `kernel-service.js` thin (with `withCtlDevice` wrapping), deleting pc's old engine files + retiring the pc Playwright harnesses, updating pc docs (`docs/linux.md`, `SOURCE.md`, `CLAUDE.md`).

**Placeholder scan:** Task 4 Step 3 ("paste the makeConsoleSession body verbatim") and Task 5 Step 2 ("keep the rest verbatim") reference existing pc code rather than reproducing it — acceptable here because the deliverable is a *relocation* of code that exists at a named pc path the implementer copies; the exact bytes live there, not in the plan. Every NEW file (bootNixSystem, index.js, the demo, serve.mjs, sync-to-pc.sh) has complete code.

**Type consistency:** `bootNixSystem({ vfs, baseUrl, onDownload?, nix?, consoleCount?, cmdline?, onLog? })` and the `handle = { consoleCount, console(vt)→{write,onData,resize,reset}, kill() }` shape are used identically in Tasks 4, 5, 6. `bootLinux` required `vmlinuxUrl`/`initrdUrl` consistent across Task 4. `terminateAllWorkers` / `installWebShims` names consistent across Tasks 3, 4, 5.

**Open items for the reviewer / human:**
1. The exact **artifact source for tests/CI** (`LINUX_WASM_ARTIFACTS`): local-dev uses pc's vendor dir; CI should `nix build` the three targets into a known dir. Confirm the CI wiring (a follow-up to this plan, or a Task 9 if CI must ship in this PR).
2. Whether to keep `web/smoke.mjs` + `_demo.png` in-tree or treat them as throwaway verification.
3. `bootNixSystem`'s `baseUrl` resolution assumes an **absolute** URL — confirm acceptable (the demos and pc always pass absolute).

## Notes for the pc plan (authored after this PR merges)

The pc-side plan will: run `runtime/sync-to-pc.sh` to populate `vendor/linux-wasm/runtime/`; rewrite `js/linux/kernel-service.js` to call `bootNixSystem({ vfs: withCtlDevice(vfs, ctlSeams), baseUrl: <vendor>, onDownload })`; delete pc's old engine files (`js/linux/boot.js`, `js/linux/ninep/*` except `ctl-bridge.test.js`+`ctl-mount`-related, `js/linux/nix-*.js`, the engine half of `session.js`); retire the pc-specific Playwright `.mjs`/`.html` engine harnesses under `scripts/linux-demo/`; keep `ctl-mount.js`+`ctl-device.js`; update `docs/linux.md`, `vendor/linux-wasm/SOURCE.md`, and the `CLAUDE.md` SDK index; and verify the Linux app boots to a shell in the desktop under Playwright with before/after screenshots.
