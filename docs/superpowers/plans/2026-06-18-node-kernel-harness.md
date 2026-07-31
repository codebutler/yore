# Node kernel harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Boot the linux-wasm guest (`vmlinux.wasm`) to a root shell from Node — no Chromium/Playwright — reusing pc's existing browser runtime unchanged, exposing both an interactive REPL and a programmatic expect API.

**Architecture:** A pure shim layer (`globalThis.Worker` over `node:worker_threads`, a `self` shim inside workers, `fetch` over `file://`) lets pc's `js/linux/boot.js` and the vendored `linux-wasm/runtime` run under Node untouched. A driver (`boot-node.mjs`) calls the existing `bootLinux()` with the nix-system wiring (MemVfs + closure store + nix-cache) and wraps the console duplex with a transcript + expect API. Two front-ends sit on top: `attach.mjs` (REPL) and `smoke-node.mjs` (a Playwright-free port of `smoke.mjs`).

**Tech Stack:** Node v24 (ESM `.mjs`, `node:worker_threads`, `node:test`, global `fetch`/`Blob`/`WebAssembly`/`Atomics`), pc's `js/linux/*` runtime, the vendored `vendor/linux-wasm/*` artifacts.

## Global Constraints

- All harness files are ESM `.mjs` under `scripts/linux-demo/node-kernel/`.
- Run everything under **`node`** (v24), never bun or a browser.
- **No edits** to `js/linux/boot.js`, `js/make-worker.js`, the 9P code, or anything under `vendor/linux-wasm/runtime/`. The harness is purely additive.
- Artifacts live at `vendor/linux-wasm/{vmlinux.wasm,initramfs.cpio.gz,store.json,store-content/,nix-cache/}`.
- The host posts `WebAssembly.Module` + a shared `WebAssembly.Memory` + SAB-backed typed arrays with **no transfer list** — all structured-cloneable across node worker_threads; the facade forwards `postMessage(msg)` as-is.
- pc commit rules: stage files **explicitly by path** (NEVER `git add -A`/`-a`); conventional-style messages (`feat(linux):`, `test(linux):`).
- Commit message footer for every commit:
  ```
  Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
  ```

---

### Task 1: `file://` + Worker fetch/shim foundation

**Files:**
- Create: `scripts/linux-demo/node-kernel/web-shims.mjs`
- Test: `scripts/linux-demo/node-kernel/web-shims.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `installWebShims(): void` — sets `globalThis.Worker` (the `WebWorker` facade) and calls `installFetchShim()`.
  - `installFetchShim(): void` — idempotently wraps `globalThis.fetch` to serve `file:` URLs from disk (404-like response for a missing file), http(s) pass through.
  - `class WebWorker` — Web-Worker-shaped facade over `node:worker_threads` with `onmessage`/`onmessageerror`/`onerror` properties, `postMessage(msg, transfer?)`, `terminate()`. Spawns `worker-bootstrap.mjs` (Task 2) with `workerData = { realUrl }`.
  - Module side-effect: importing `web-shims.mjs` runs `installWebShims()`.

- [ ] **Step 1: Write the failing test**

```js
// web-shims.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installFetchShim } from "./web-shims.mjs";

test("file:// fetch reads bytes, json, and 404s a missing file", async () => {
  installFetchShim();
  const dir = await mkdtemp(join(tmpdir(), "wsf-"));
  const p = join(dir, "x.json");
  await writeFile(p, '{"hello":"world"}');
  const url = pathToFileURL(p).href;

  const r = await fetch(url);
  assert.equal(r.ok, true);
  assert.deepEqual(await r.json(), { hello: "world" });
  assert.equal(new Uint8Array(await (await fetch(url)).arrayBuffer()).length, 17);

  const miss = await fetch(pathToFileURL(join(dir, "nope")).href);
  assert.equal(miss.ok, false);
  assert.equal(miss.status, 404);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/web-shims.test.mjs`
Expected: FAIL — cannot resolve `./web-shims.mjs` (module not found).

- [ ] **Step 3: Write minimal implementation**

```js
// web-shims.mjs — install the browser globals the linux-wasm runtime expects
// (Worker over node:worker_threads, fetch over file://) so js/linux/boot.js runs
// unchanged under Node. Side-effect import installs everything; explicit
// installFetchShim() is used by worker-bootstrap.mjs.
import { Worker as NodeWorker } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const BOOTSTRAP = new URL("./worker-bootstrap.mjs", import.meta.url);

// boot.js → make-worker.js calls `new Worker(url, {type:"module"})`; we spawn
// worker-bootstrap.mjs which installs a `self` shim then imports the real worker.
class WebWorker {
  constructor(url /* , _opts */) {
    this.onmessage = null;
    this.onmessageerror = null;
    this.onerror = null;
    this._w = new NodeWorker(fileURLToPath(BOOTSTRAP), {
      workerData: { realUrl: String(url) },
    });
    this._w.on("message", (data) => this.onmessage?.({ data }));
    this._w.on("messageerror", (e) => this.onmessageerror?.(e));
    this._w.on("error", (err) =>
      this.onerror?.({
        message: err?.message ?? String(err),
        filename: "",
        lineno: 0,
        colno: 0,
        error: err,
      }),
    );
  }
  // Host posts Module + shared Memory + SAB arrays — all cloneable, no transfer.
  postMessage(msg, transfer) {
    this._w.postMessage(msg, transfer);
  }
  terminate() {
    return this._w.terminate();
  }
}
export { WebWorker };

export function installFetchShim() {
  if (globalThis.__fileFetchInstalled) return;
  const native = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input?.url ?? String(input);
    if (url.startsWith("file:")) return fileResponse(url);
    return native(input, init);
  };
  globalThis.__fileFetchInstalled = true;
}

async function fileResponse(url) {
  const path = fileURLToPath(url);
  let buf;
  try {
    buf = await readFile(path);
  } catch (e) {
    if (e.code === "ENOENT")
      return {
        ok: false,
        status: 404,
        url,
        arrayBuffer: async () => {
          throw new Error("404 " + url);
        },
        text: async () => "",
        json: async () => {
          throw new Error("404 " + url);
        },
        body: null,
      };
    throw e;
  }
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    ok: true,
    status: 200,
    url,
    arrayBuffer: async () => u8.slice().buffer,
    text: async () => buf.toString("utf8"),
    json: async () => JSON.parse(buf.toString("utf8")),
    // nix-closure-store streams via r.body.getReader() when present; body:null
    // makes it fall back to arrayBuffer().
    body: null,
  };
}

export function installWebShims() {
  if (!globalThis.Worker) globalThis.Worker = WebWorker;
  installFetchShim();
}

installWebShims();
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/web-shims.test.mjs`
Expected: PASS (1 test). (A console warning about `worker-bootstrap.mjs` not existing is fine — the Worker facade isn't exercised by this test.)

- [ ] **Step 5: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/web-shims.mjs scripts/linux-demo/node-kernel/web-shims.test.mjs
git commit -m "feat(linux): file:// + Worker shims for the Node kernel harness

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: Worker bridge (`self` shim + bootstrap), proven by an echo test

**Files:**
- Create: `scripts/linux-demo/node-kernel/worker-bootstrap.mjs`
- Create: `scripts/linux-demo/node-kernel/echo-fixture.worker.mjs` (test fixture)
- Test: `scripts/linux-demo/node-kernel/worker-bridge.test.mjs`

**Interfaces:**
- Consumes: `WebWorker` + `installFetchShim` from `web-shims.mjs` (Task 1).
- Produces: `worker-bootstrap.mjs` — a Node worker entry that installs `globalThis.self` (`self.postMessage(msg, transfer)` → `parentPort.postMessage`; `parentPort` `message`/`messageerror` → `self.onmessage`/`self.onmessageerror`), re-applies the fetch shim, then `await import(workerData.realUrl)`. This is exactly the contract `vendor/linux-wasm/runtime/kernel-worker.js` relies on (it only touches `self.*`).

- [ ] **Step 1: Write the failing test**

This proves the two things the real boot depends on: (a) a worker written against `self.*` runs under the bootstrap, and (b) a shared `WebAssembly.Memory` posted to the worker is genuinely shared (the worker's write is visible on the main thread).

```js
// worker-bridge.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { WebWorker } from "./web-shims.mjs";

test("bootstrap maps self.* and shares WebAssembly.Memory", async () => {
  const fixture = new URL("./echo-fixture.worker.mjs", import.meta.url).href;
  const w = new WebWorker(fixture, { type: "module" });
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });

  const ack = new Promise((resolve) => {
    w.onmessage = (e) => resolve(e.data);
  });
  w.postMessage({ method: "poke", memory, value: 0xbeef });
  const reply = await ack;

  assert.equal(reply.method, "ack");
  // The worker wrote 0xbeef into the shared memory at i32 index 0.
  assert.equal(new Int32Array(memory.buffer)[0], 0xbeef);
  w.terminate();
});
```

```js
// echo-fixture.worker.mjs — a tiny worker written against the Web-Worker `self`
// API (no node:worker_threads import), to prove worker-bootstrap.mjs provides it.
self.onmessage = (e) => {
  const { method, memory, value } = e.data;
  if (method === "poke") {
    new Int32Array(memory.buffer)[0] = value; // shared-memory write
    self.postMessage({ method: "ack" });
  }
};
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/worker-bridge.test.mjs`
Expected: FAIL — the worker errors because `worker-bootstrap.mjs` does not exist, so `self` is undefined and no `ack` ever arrives (test times out / rejects).

- [ ] **Step 3: Write minimal implementation**

```js
// worker-bootstrap.mjs — Node worker entry. Installs the `self` shim the
// linux-wasm kernel-worker expects, re-applies the file:// fetch shim, then
// imports the real worker module passed as workerData.realUrl.
import { parentPort, workerData } from "node:worker_threads";
import { installFetchShim } from "./web-shims.mjs";

installFetchShim();

const self = {
  onmessage: null,
  onmessageerror: null,
  postMessage: (msg, transfer) => parentPort.postMessage(msg, transfer),
};
globalThis.self = self;

parentPort.on("message", (data) => self.onmessage?.({ data }));
parentPort.on("messageerror", (e) => self.onmessageerror?.(e));

await import(workerData.realUrl);
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/worker-bridge.test.mjs`
Expected: PASS (1 test). This confirms the worker bridge — the single biggest risk — works under Node.

- [ ] **Step 5: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/worker-bootstrap.mjs scripts/linux-demo/node-kernel/echo-fixture.worker.mjs scripts/linux-demo/node-kernel/worker-bridge.test.mjs
git commit -m "feat(linux): Node worker bootstrap (self shim) + shared-memory proof

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: `boot-node.mjs` driver + expect API + MVP end-to-end boot

**Files:**
- Create: `scripts/linux-demo/node-kernel/boot-node.mjs`
- Test: `scripts/linux-demo/node-kernel/boot-mvp.test.mjs`

**Interfaces:**
- Consumes: `web-shims.mjs` (side effect); `bootLinux` from `../../../js/linux/boot.js`; `MemVfs` from `../../../js/linux/ninep/mem-vfs.js`; `createNixClosureStore` from `../../../js/linux/nix-closure-store.js`; `createNixCacheExport` from `../../../js/linux/nix-cache.js`.
- Produces: `async bootNode(opts?) → session` where
  `opts = { vfs?, seed?, nix?: boolean (default true), consoleCount?, cmdline?, onLog? }`
  and `session = { handle, consoleCount, console(n)→{write,onData,resize,reset}, snapshot(n=0)→string, send(s, n=0), waitForOutput(re, ms=15000, n=0)→Promise<boolean>, waitForPrompt(ms=45000, n=0)→Promise<boolean> (throws Error "KERNEL_PANIC" on a boot panic), kill() }`.

- [ ] **Step 1: Write the failing test**

The MVP integration test: boot to a shell prompt and round-trip one command. `nix: false` keeps it to the fast busybox boot (no 27 MB closure) so the bridge is proven quickly.

```js
// boot-mvp.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { bootNode } from "./boot-node.mjs";

test("boots to a shell prompt and runs a command", async () => {
  const s = await bootNode({ nix: false });
  try {
    const reached = await s.waitForPrompt(60000);
    assert.equal(reached, true, "shell prompt not reached:\n" + s.snapshot().slice(-1000));
    s.send("echo NODE_HARNESS_OK\n");
    assert.equal(await s.waitForOutput(/NODE_HARNESS_OK/, 15000), true);
  } finally {
    s.kill();
  }
}, { timeout: 90000 });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/boot-mvp.test.mjs`
Expected: FAIL — cannot resolve `./boot-node.mjs`.

- [ ] **Step 3: Write minimal implementation**

```js
// boot-node.mjs — boot the linux-wasm guest to a shell from Node (no browser).
// Reuses js/linux/boot.js + the nix-system wiring (closure store + nix-cache),
// returning a session with raw consoles + an expect API (send/waitForOutput).
import "./web-shims.mjs";
import { bootLinux } from "../../../js/linux/boot.js";
import { MemVfs } from "../../../js/linux/ninep/mem-vfs.js";
import { createNixClosureStore } from "../../../js/linux/nix-closure-store.js";
import { createNixCacheExport } from "../../../js/linux/nix-cache.js";

const VENDOR = new URL("../../../vendor/linux-wasm/", import.meta.url);
const u = (p) => new URL(p, VENDOR).href;
const dec = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function bootNode(opts = {}) {
  const vfs = opts.vfs || MemVfs.from(opts.seed || { Home: {} });
  const useNix = opts.nix !== false;
  const handle = await bootLinux({
    vfs,
    vmlinuxUrl: u("vmlinux.wasm"),
    initrdUrl: u("initramfs.cpio.gz"),
    consoleCount: opts.consoleCount,
    cmdline: opts.cmdline,
    onLog: opts.onLog,
    nixStore: useNix ? await createNixClosureStore(u("store.json")) : undefined,
    nixCache: useNix ? createNixCacheExport(u("nix-cache")) : undefined,
  });

  const transcripts = new Map();
  const tapped = new Set();
  const tap = (n) => {
    if (tapped.has(n)) return;
    transcripts.set(n, "");
    handle.console(n).onData((bytes) =>
      transcripts.set(n, transcripts.get(n) + dec.decode(bytes)),
    );
    tapped.add(n);
  };

  return {
    handle,
    consoleCount: handle.consoleCount,
    console: (n) => handle.console(n),
    snapshot(n = 0) {
      tap(n);
      return transcripts.get(n) || "";
    },
    send(s, n = 0) {
      handle.console(n).write(s);
    },
    async waitForOutput(re, ms = 15000, n = 0) {
      tap(n);
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (re.test(transcripts.get(n) || "")) return true;
        await sleep(200);
      }
      return false;
    },
    async waitForPrompt(ms = 45000, n = 0) {
      tap(n);
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const b = transcripts.get(n) || "";
        if (/panic/i.test(b)) throw new Error("KERNEL_PANIC");
        if (/[#$]\s*$/.test(b.trimEnd())) return true;
        await sleep(500);
      }
      return false;
    },
    kill() {
      handle.kill();
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ~/Code/pc && node --test scripts/linux-demo/node-kernel/boot-mvp.test.mjs`
Expected: PASS (1 test) — boot reaches a prompt and echoes `NODE_HARNESS_OK`.

If it fails, check the three risk sites from the spec in this order: (a) closure store is off for this test (`nix:false`), so rule out fetch; (b) confirm `kernel-worker.js`'s `window.` site (kernel-worker.js:394 region) is not hit — it sits in a host-callback comment block, expected dead under Node; (c) print `s.snapshot()` tail for the kernel boot log.

- [ ] **Step 5: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/boot-node.mjs scripts/linux-demo/node-kernel/boot-mvp.test.mjs
git commit -m "feat(linux): boot-node driver + expect API, boots to a shell under Node

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: `attach.mjs` interactive REPL

**Files:**
- Create: `scripts/linux-demo/node-kernel/attach.mjs`

**Interfaces:**
- Consumes: `bootNode` from `boot-node.mjs` (Task 3).
- Produces: an executable entrypoint `node scripts/linux-demo/node-kernel/attach.mjs [--no-nix]` that pipes stdin↔console(0), forwards terminal resizes, and exits on Ctrl-].

- [ ] **Step 1: Write the implementation**

(This task is I/O glue over the already-tested `bootNode`; its verification is a scripted run rather than a unit test, since it manipulates the real TTY.)

```js
// attach.mjs — interactive REPL: drop into the guest shell from Node.
// Usage: node scripts/linux-demo/node-kernel/attach.mjs [--no-nix]
// Detach + shut down with Ctrl-] .
import { bootNode } from "./boot-node.mjs";

const nix = !process.argv.includes("--no-nix");
process.stderr.write(`[attach] booting kernel (nix=${nix})…\n`);
const s = await bootNode({ nix });

const con = s.console(0);
con.onData((b) => process.stdout.write(b));

const stdin = process.stdin;
stdin.setRawMode?.(true);
stdin.resume();
stdin.on("data", (buf) => {
  if (buf.length === 1 && buf[0] === 0x1d) { // Ctrl-]
    process.stderr.write("\n[attach] detaching\n");
    stdin.setRawMode?.(false);
    s.kill();
    process.exit(0);
  }
  con.write(buf);
});

const syncSize = () => {
  if (process.stdout.columns) con.resize(process.stdout.columns, process.stdout.rows);
};
syncSize();
process.stdout.on("resize", syncSize);
process.stderr.write("[attach] attached to hvc0 — Ctrl-] to quit\n");
```

- [ ] **Step 2: Verify it runs and reaches a shell (scripted, non-interactive)**

Run (pipes a command in, waits for boot, greps the output, then the Ctrl-] byte `\x1d` quits):

```bash
cd ~/Code/pc
( sleep 50; printf 'echo ATTACH_OK\n'; sleep 5; printf '\x1d' ) \
  | node scripts/linux-demo/node-kernel/attach.mjs --no-nix | tee /tmp/attach-out.txt
grep -q ATTACH_OK /tmp/attach-out.txt && echo "ATTACH PASS" || echo "ATTACH FAIL"
```

Expected: prints `ATTACH PASS` (the guest echoed the command back through hvc0), and the process exits cleanly on the Ctrl-] byte.

- [ ] **Step 3: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/attach.mjs
git commit -m "feat(linux): attach.mjs — interactive guest shell REPL under Node

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 5: `smoke-node.mjs` — Playwright-free port of the smoke test

**Files:**
- Create: `scripts/linux-demo/node-kernel/smoke-node.mjs`

**Interfaces:**
- Consumes: `bootNode` from `boot-node.mjs` (Task 3); `MemVfs` from `../../../js/linux/ninep/mem-vfs.js`.
- Produces: an executable `node scripts/linux-demo/node-kernel/smoke-node.mjs` with `smoke.mjs`'s exit-code contract — `0` pass / `1` fail / `2` inconclusive (boot panic).

- [ ] **Step 1: Write the implementation**

(`smoke-node.mjs` *is* the test — an integration runner with exit codes, mirroring the existing `smoke.mjs`. It seeds a real MemVfs file, boots once with the full nix-system wiring, and asserts the read/write/ls path plus the `nix-env -iA sl` substitution from the cache.)

```js
// smoke-node.mjs — Node port of smoke.mjs (no Playwright). Boots ONCE with the
// full nix-system wiring and runs the cheap per-boot assertions:
//   prompt → 9P read → write/overwrite/append → ls → nix-env -iA sl.
// Exit: 0 pass / 1 fail / 2 inconclusive (boot panic — re-run).
import { bootNode } from "./boot-node.mjs";
import { MemVfs } from "../../../js/linux/ninep/mem-vfs.js";

const vfs = MemVfs.from({
  Home: { "pc-9p-proof.txt": "written by pc's vfs.write\n" },
});

let pass = true;
const check = (ok, label, extra = "") => {
  console.log(`  ${ok ? "ok" : "FAIL"}  ${label}${extra}`);
  pass = pass && ok;
};

const s = await bootNode({ vfs });

try {
  let reached;
  try {
    reached = await s.waitForPrompt(90000);
  } catch (e) {
    if (e.message === "KERNEL_PANIC") {
      console.log("[smoke-node] INCONCLUSIVE — kernel panic on boot; re-run");
      s.kill();
      process.exit(2);
    }
    throw e;
  }
  check(reached, "shell prompt reached");
  check(/9pnet: Installing 9P2000 support/.test(s.snapshot()), "9P core registered");

  // read path
  s.send("cat /mnt/yore/Home/pc-9p-proof.txt\n");
  check(await s.waitForOutput(/written by pc's vfs\.write/), "cat reads a real-VFS file over 9P");

  // write / overwrite / append round-trip back to the host VFS
  const FILE = "/Home/smoke-wtest.txt";
  const readVfs = async () => (await vfs.readBlob(FILE)).text();
  const writeCheck = async (cmd, expect, label) => {
    s.send(cmd);
    await new Promise((r) => setTimeout(r, 2500));
    const got = await readVfs().catch((e) => "ERR:" + e.message);
    check(got === expect, label, got === expect ? "" : `: vfs sees ${JSON.stringify(got)} (expected ${JSON.stringify(expect)})`);
  };
  await writeCheck(`echo hello-from-linux > /mnt/yore${FILE}\n`, "hello-from-linux\n", "write");
  await writeCheck(`echo hi > /mnt/yore${FILE}\n`, "hi\n", "overwrite (O_TRUNC)");
  await writeCheck(`echo more >> /mnt/yore${FILE}\n`, "hi\nmore\n", "append");

  // directory read-back
  s.send("ls /mnt/yore/Home\n");
  check(await s.waitForOutput(/smoke-wtest\.txt/), "ls lists the written file");

  // nix-system: substitute a package from the committed binary cache
  s.send("nix-env -iA sl\n");
  check(
    await s.waitForOutput(/installing 'sl|building path|sl-[0-9]/, 180000),
    "nix-env -iA sl substitutes from the cache",
  );
} finally {
  if (!pass) console.log("\n── console transcript (tail) ──\n" + s.snapshot().slice(-2000));
  s.kill();
}

console.log("\n[smoke-node] " + (pass ? "PASS" : "FAIL"));
process.exit(pass ? 0 : 1);
```

- [ ] **Step 2: Run it**

Run: `cd ~/Code/pc && node scripts/linux-demo/node-kernel/smoke-node.mjs`
Expected: all `ok` lines, final `[smoke-node] PASS`, exit 0. (A boot panic prints INCONCLUSIVE / exit 2 — re-run.)

If the `nix-env` regex doesn't match, capture the real output (`s.snapshot()` tail is printed on failure) and tighten the regex to the actual success line; do not relax the read/write/ls checks.

- [ ] **Step 3: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/smoke-node.mjs
git commit -m "test(linux): smoke-node — Playwright-free boot+9P+nix smoke under Node

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 6: README for the harness

**Files:**
- Create: `scripts/linux-demo/node-kernel/README.md`

**Interfaces:**
- Consumes: the finished harness.
- Produces: usage docs.

- [ ] **Step 1: Write the README**

```markdown
# node-kernel — boot the linux-wasm guest from Node (no browser)

Boots `vendor/linux-wasm/vmlinux.wasm` to a guest root shell under Node, reusing
pc's browser runtime (`js/linux/boot.js`, the 9P stack, the vendored runtime)
unchanged. It shims the three browser globals the runtime needs — `Worker`
(over `node:worker_threads`), a worker-side `self`, and `fetch` over `file://`.

## Use

```sh
# Interactive shell (Ctrl-] to quit). Drop --no-nix for the full /nix closure.
node scripts/linux-demo/node-kernel/attach.mjs --no-nix

# Playwright-free smoke test (boot + 9P read/write/ls + nix-env -iA sl).
node scripts/linux-demo/node-kernel/smoke-node.mjs

# Unit tests for the shims + worker bridge.
node --test scripts/linux-demo/node-kernel/*.test.mjs
```

## Programmatic (expect API)

```js
import { bootNode } from "./boot-node.mjs";
const s = await bootNode({ nix: true });   // or { vfs }, { seed }, { nix:false }
await s.waitForPrompt();
s.send("uname -a\n");
await s.waitForOutput(/Linux/);
s.kill();
```

`bootNode` returns `{ console(n), consoleCount, snapshot(n), send(s,n),
waitForOutput(re,ms,n), waitForPrompt(ms,n), kill() }`. `waitForPrompt` throws
`Error("KERNEL_PANIC")` on a boot panic.

## How it works

`web-shims.mjs` installs `globalThis.Worker` (a facade spawning
`worker-bootstrap.mjs`) and a `file://`-aware `fetch`. `worker-bootstrap.mjs`
installs `self` and imports the real `kernel-worker.js`. `boot-node.mjs` calls
the existing `bootLinux()` with `MemVfs` + the nix closure store + the nix-cache
export (same wiring as `js/linux/kernel-service.js`). No runtime files are
modified.
```

- [ ] **Step 2: Commit**

```bash
cd ~/Code/pc
git add scripts/linux-demo/node-kernel/README.md
git commit -m "docs(linux): README for the Node kernel harness

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Notes for the implementer

- **Boot is slow** (~30–60 s even from Node; the nix-system boot fetches the 27 MB closure lazily). Test timeouts are generous on purpose — don't shrink them.
- **The worker bridge (Task 2) is the gate.** If its echo test fails, stop and debug there before touching boot — everything downstream depends on shared `WebAssembly.Memory` + `self` working under node worker_threads.
- **Concurrency / eval cache:** unrelated to nix-wasm's daemon — this harness is pure Node + the vendored artifacts; no `sudo`/`nix build` needed at runtime.
- **Refresh artifacts** by rebuilding in the nix-wasm repo (`nix build .#kernel`, `.#wasm-store-manifest`, etc.) and re-vendoring into `vendor/linux-wasm/`; out of scope for this plan.
