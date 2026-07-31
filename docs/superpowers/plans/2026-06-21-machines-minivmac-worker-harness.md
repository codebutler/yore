# Mini vMac backend + off-main-thread worker harness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Mini vMac (68k Macintosh, System 6.0.8) backend for the Machines app, running the emulator wasm off the main thread on a new reusable `js/wasm-worker/` harness.

**Architecture:** The `mihaip/minivmac` fork's emscripten target (`-api esc`, `OSGLUESC.c`) drives a global `workerApi` object instead of the DOM — video via `blit()`, disks via `disks.*`, input via a locked SharedArrayBuffer, audio via `enqueueAudio()`. We build that wasm, then implement `workerApi` as a Web-Worker host (`emulator-worker.js`) talking to the main thread (`worker-host.js`) over two SharedArrayBuffers (framebuffer + control/input). Mini vMac is the first consumer; the harness is engine-agnostic so DOOM/ScummVM/TIC-80/v86 can migrate later (separate epic).

**Tech Stack:** Vanilla ES modules, Web Workers, SharedArrayBuffer + Atomics, emscripten (emsdk) for the engine build, `bun test` for leaf logic, Playwright for DOM/worker/canvas verification.

## Global Constraints

- **No remote runtime fetches.** Engine, ROM, and disk are all vendored under `vendor/minivmac/`. No CDN/`import()` from a remote origin. (Confirmed: no CORS-enabled Mac-asset host works under our COEP `require-corp`.)
- **Cross-origin isolation is required and already on** (COEP `require-corp` + COOP `same-origin`) — that's what makes `SharedArrayBuffer` available. `dev-server.py` sends these headers; prod uses `coi-serviceworker.js`. Playwright must run cross-origin-isolated (use `dev-server.py`, not stock http.server).
- **Shadow DOM:** the VM canvas lives in the app body's shadow root. Query via the content `root`, never `win.querySelector`. The worker host receives the canvas element directly (no `document` lookups).
- **No browser-native chrome.** Dialogs via `js/dialog.js`, glyphs via `px-*`, cursors via `var(--cursor-*)`, status via `<yore-statusbar>`.
- **Staging:** never `git add -A`. Stage explicit paths. Commit messages conventional (`feat(machines):`, `feat(wasm-worker):`), with the two trailers (Co-Authored-By + Claude-Session).
- **Four CI gates before PR:** `bun run lint && bun run format:check && bun run typecheck && bun test` all green. `bun run format` auto-fixes.
- **Network naming:** any network-visible id uses `cb`, not `codebutler`. (N/A here — fully local.)
- **Upstream pin:** `mihaip/minivmac` @ `d57bcead53b68867b4c6aa1f3e4915ac669361f4`.

---

## Milestone A — Build the engine + prove it boots (the gate)

If A3 can't boot the Mac, STOP and reassess engine strategy before building the harness.

### Task A1: Build the Mini vMac Plus esc wasm

**Files:**
- Create: `vendor/minivmac/build.sh`
- Create (build output, committed): `vendor/minivmac/minivmac.js`, `vendor/minivmac/minivmac.wasm`

**Interfaces:**
- Produces: vendored `vendor/minivmac/minivmac.js` (classic emscripten glue, loadable via `importScripts`) exporting a `Module` factory with `FS`, `callMain`, `HEAPU8`, `_malloc`, `stringToUTF8`, `lengthBytesUTF8`, `UTF8ToString`. The glue calls a global `workerApi` (defined by later tasks).

- [ ] **Step 1: Write the build recipe**

`vendor/minivmac/build.sh`:
```bash
#!/usr/bin/env bash
# Builds the Mac Plus "esc" (emscripten) target of Mini vMac into
# vendor/minivmac/{minivmac.js,minivmac.wasm}. Requires emsdk on PATH
# (source emsdk_env.sh first) and a C compiler for the setup tool.
# Rebuild, never hand-edit, the output. Upstream: mihaip/minivmac (fork with
# the esc target; upstream Gryphel Mini vMac has no emscripten target).
set -euo pipefail
PIN=d57bcead53b68867b4c6aa1f3e4915ac669361f4
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone https://github.com/mihaip/minivmac "$WORK/minivmac"
git -C "$WORK/minivmac" checkout "$PIN"
cd "$WORK/minivmac"

# setup tool → generate the emscripten Makefile for the Plus variant.
# emscripten_setup.sh with no args = Mac Plus (per rebuild-all-emulators.sh).
./emscripten_setup.sh
emmake make -j"$(nproc)"

# The esc build emits minivmac.{js,wasm} (or minivmac-Plus.*). Normalize names.
out_js=$(ls minivmac*.js | head -1)
out_wasm=$(ls minivmac*.wasm | head -1)
cp "$out_js"   "$HERE/minivmac.js"
cp "$out_wasm" "$HERE/minivmac.wasm"
echo "Built: $HERE/minivmac.js + minivmac.wasm"
```

- [ ] **Step 2: Run the build**

Run: `source <emsdk>/emsdk_env.sh && bash vendor/minivmac/build.sh`
Expected: `vendor/minivmac/minivmac.js` and `minivmac.wasm` exist; non-zero sizes. If `emscripten_setup.sh` errors on the esc target, capture the error — this is the single highest-risk step; resolve it (likely an emsdk version or a missing `-api esc` flag) before continuing.

- [ ] **Step 3: Smoke-check the glue interface**

Run: `node -e "globalThis.workerApi={}; const f=require('./vendor/minivmac/minivmac.js'); console.log(typeof f)"`
(Expect it to at least parse/define a Module factory without throwing at import. Full boot is Task A3.) Record in `vendor/minivmac/README.md` (created in A2) the exact exported runtime methods you observe (`grep -oE 'callMain|FS|HEAPU8|_malloc|stringToUTF8' minivmac.js`).

- [ ] **Step 4: Commit**

```bash
chmod +x vendor/minivmac/build.sh
git add vendor/minivmac/build.sh vendor/minivmac/minivmac.js vendor/minivmac/minivmac.wasm
git commit -m "feat(minivmac): build the Mac Plus esc wasm engine

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task A2: Vendor the ROM, the boot disk, and provenance

**Files:**
- Create (committed binaries): `vendor/minivmac/vMac-Plus.rom`, `vendor/minivmac/System-6.0.8.dsk`
- Create: `vendor/minivmac/README.md`

**Interfaces:**
- Produces: `vendor/minivmac/vMac-Plus.rom` (~128 KB Mac Plus ROM) and `vendor/minivmac/System-6.0.8.dsk` (~0.78 MB, bootable 800K floppy). Consumed by the backend (Task C2) and the spike (A3).

- [ ] **Step 1: Acquire the assets**

Obtain a Macintosh Plus ROM (vMac.ROM / Mac-Plus.rom, 131072 bytes) and a bootable System 6.0.8 800K disk image (819200 bytes). Verify the disk boots in a desktop Mini vMac before vendoring.

- [ ] **Step 2: Place + checksum**

```bash
ls -l vendor/minivmac/vMac-Plus.rom vendor/minivmac/System-6.0.8.dsk
shasum -a 256 vendor/minivmac/vMac-Plus.rom vendor/minivmac/System-6.0.8.dsk
```
Expected: ROM 131072 bytes, disk 819200 bytes.

- [ ] **Step 3: Write provenance README**

`vendor/minivmac/README.md` documenting: upstream fork + pin, the build command, each asset's source + sha256 + size, the redistribution posture (same as infinitemac), and the glue interface notes from A1 Step 3.

- [ ] **Step 4: Commit**

```bash
git add vendor/minivmac/vMac-Plus.rom vendor/minivmac/System-6.0.8.dsk vendor/minivmac/README.md
git commit -m "feat(minivmac): vendor Mac Plus ROM + System 6.0.8 boot disk + provenance

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task A3: Throwaway single-thread host — prove the wasm boots to the Finder

Before any SAB/worker plumbing, prove the engine + the `workerApi` shape with the simplest possible host: a synchronous, main-thread `workerApi` in a standalone HTML page. This isolates "does the engine work + do I understand the protocol" from "is my SAB plumbing correct."

**Files:**
- Create (throwaway, NOT committed to `js/`): `scripts/minivmac-spike.html`

**Interfaces:**
- Consumes: A1 glue, A2 ROM+disk.
- Produces: a documented, verified understanding of every `workerApi` method the glue calls at boot. This understanding is the contract `protocol.js` + `emulator-worker.js` (Milestone B) implement.

- [ ] **Step 1: Write the minimal main-thread host**

`scripts/minivmac-spike.html` — a single page that:
- Has `<canvas id="screen" width="512" height="342">`.
- Defines `window.workerApi` with synchronous implementations:
  - `disks`: an array of `{name, bytes}` (the fetched `.dsk`); `open(name)→index`, `read(id,ptr,start,count)` copies `bytes.subarray(start,start+count)` into `Module.HEAPU8.set(..., ptr)`, `write` copies back, `size(id)→bytes.length`, `close()`, `consumeDiskName()→null`.
  - `blit(ptr,len,rect)`: if `len`, build `ImageData` from `Module.HEAPU8.subarray(ptr,ptr+len)` (already RGBA, W×H×4) and `ctx.putImageData`.
  - `didOpenVideo(w,h)`, `didOpenAudio(...)`, `enqueueAudio()→0` (no-op), `sleep(ms)` no-op.
  - input lock: `acquireInputLock()→1`, `releaseInputLock()`, `getInputValue(addr)→-1` (no input), `InputBufferAddresses` an object of distinct integer addrs (values arbitrary here).
- Loads `minivmac.js`, in `Module.preRun` writes `/prefs` (`rom vMac-Plus.rom\ndisk System-6.0.8.dsk\nscreen win/512/342\n`) and `FS.createDataFile('/','vMac-Plus.rom',romBytes,...)` + the disk, then `Module.callMain([])`.

- [ ] **Step 2: Boot it under the no-store dev server + Playwright**

Run: `python3 dev-server.py 8055` then a Playwright script (`chromium.launch({args:['--no-sandbox']})`) that opens `http://localhost:8055/scripts/minivmac-spike.html`, waits ~8s, and screenshots `#screen`.
Expected: the canvas shows the Macintosh boot (happy Mac → Finder desktop with menu bar). Save the screenshot.

- [ ] **Step 3: Record the verified protocol**

In `vendor/minivmac/README.md`, append a "workerApi protocol (verified)" section: each method, argument meaning, return contract, and the heap-pointer/RGBA framebuffer details — exactly as proven by the boot. This is the source of truth for Milestone B.

- [ ] **Step 4: Commit the findings (spike HTML stays as a scripts/ reference)**

```bash
git add scripts/minivmac-spike.html vendor/minivmac/README.md
git commit -m "feat(minivmac): prove esc wasm boots to Finder via a minimal main-thread host

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

---

## Milestone B — The off-main-thread harness (`js/wasm-worker/`)

### Task B1: `protocol.js` — SAB layout + helpers (pure, bun-tested)

**Files:**
- Create: `js/wasm-worker/protocol.js`
- Test: `js/wasm-worker/protocol.test.js`

**Interfaces:**
- Produces:
  - `INPUT` — frozen map of Int32 indices into the control SAB: `{ lock, mouseButtonState, mousePositionFlag, mousePositionX, mousePositionY, keyEventFlag, keyCode, keyState, speedFlag, speed, frameReady, screenW, screenH, running }`. (Superset of the fields `OSGLUESC.c` reads, plus harness status words.)
  - `CONTROL_I32_LEN` (number) — length of the control `Int32Array`.
  - `framebufferByteLength(maxW, maxH)` → `maxW*maxH*4`.
  - `LOCK_FREE = 0`, `LOCK_HELD = 1`.
  - `acquireLock(i32)` / `releaseLock(i32)` — `Atomics.compareExchange`/`store` on `INPUT.lock`; `acquireLock` returns `1` on success, `0` if already held (matches `OSGLUESC.c`'s `if(!lock) return;`).

- [ ] **Step 1: Write the failing test**

`js/wasm-worker/protocol.test.js`:
```js
import { test, expect } from "bun:test";
import { INPUT, CONTROL_I32_LEN, framebufferByteLength, acquireLock, releaseLock, LOCK_FREE, LOCK_HELD } from "./protocol.js";

test("input indices are distinct and within the control buffer", () => {
  const vals = Object.values(INPUT);
  expect(new Set(vals).size).toBe(vals.length);
  for (const v of vals) expect(v).toBeLessThan(CONTROL_I32_LEN);
});

test("framebuffer length is RGBA-sized", () => {
  expect(framebufferByteLength(512, 342)).toBe(512 * 342 * 4);
});

test("lock is exclusive then re-acquirable", () => {
  const i32 = new Int32Array(CONTROL_I32_LEN);
  expect(acquireLock(i32)).toBe(1);
  expect(i32[INPUT.lock]).toBe(LOCK_HELD);
  expect(acquireLock(i32)).toBe(0);   // already held
  releaseLock(i32);
  expect(i32[INPUT.lock]).toBe(LOCK_FREE);
  expect(acquireLock(i32)).toBe(1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun test js/wasm-worker/protocol.test.js`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `protocol.js`**

```js
// protocol.js — shared SAB layout for the wasm-worker harness. Both the
// main-thread host and the worker import this so their views can't drift.
// Leaf module: no DOM, no imports — bun-testable.

// Control SAB is an Int32Array. Named indices (NOT byte offsets); the worker
// exposes these to the engine via workerApi.InputBufferAddresses, and the host
// writes them. The mouse/key/speed fields mirror exactly what OSGLUESC.c reads.
export const INPUT = Object.freeze({
  lock: 0,
  mouseButtonState: 1,   // -1 = no change, 0 = up, 1 = down
  mousePositionFlag: 2,  // 1 = new position present this tick
  mousePositionX: 3,     // Mac screen coords
  mousePositionY: 4,
  keyEventFlag: 5,       // 1 = a key event present
  keyCode: 6,            // Mac key code (MKC_*)
  keyState: 7,           // 0 = up, 1 = down
  speedFlag: 8,
  speed: 9,
  frameReady: 10,        // host status: worker set a new frame
  screenW: 11,           // worker → host: video dims (from didOpenVideo)
  screenH: 12,
  running: 13,           // 1 while the engine main loop is live
});

export const CONTROL_I32_LEN = 16; // round up past the highest index

export const LOCK_FREE = 0;
export const LOCK_HELD = 1;

export function framebufferByteLength(maxW, maxH) {
  return maxW * maxH * 4; // engine writes RGBA (CLUT_BWTo32bit on the C side)
}

export function acquireLock(i32) {
  return Atomics.compareExchange(i32, INPUT.lock, LOCK_FREE, LOCK_HELD) === LOCK_FREE
    ? 1
    : 0;
}

export function releaseLock(i32) {
  Atomics.store(i32, INPUT.lock, LOCK_FREE);
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `bun test js/wasm-worker/protocol.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add js/wasm-worker/protocol.js js/wasm-worker/protocol.test.js
git commit -m "feat(wasm-worker): SAB layout + lock protocol for the emulator harness

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task B2: `emulator-worker.js` — the `workerApi` host (worker side)

**Files:**
- Create: `js/wasm-worker/emulator-worker.js`

**Interfaces:**
- Consumes: `protocol.js` (`INPUT`, `framebufferByteLength`); the engine glue via `importScripts(engineUrl)`; an init message `{ engineUrl, romBytes, diskBytes, framebufferSAB, controlSAB, audioPort }`.
- Produces: drives the engine; writes RGBA frames into `framebufferSAB`; reads input from `controlSAB`; posts `{type:"video", w, h}` and `{type:"exit"}` to the host. Responds to `{type:"readDisk", index}` with the current disk bytes (for snapshots).

- [ ] **Step 1: Implement the worker**

```js
// emulator-worker.js — runs the emscripten emulator glue and implements the
// global `workerApi` it calls (video blit, disk I/O, input, audio). Talks to
// the main thread over two SharedArrayBuffers defined in protocol.js. This is
// the engine-agnostic worker side of the harness; Mini vMac is the first user.
import { INPUT } from "./protocol.js";

let control;        // Int32Array view on the control SAB
let frame;          // Uint8Array view on the framebuffer SAB
let disks = [];     // [{ name, bytes: Uint8Array }]
let audioPort = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") return boot(m);
  if (m.type === "readDisk") {
    const d = disks[m.index];
    self.postMessage({ type: "disk", index: m.index, bytes: d ? d.bytes.slice() : null });
  }
};

function boot({ engineUrl, romBytes, diskBytes, framebufferSAB, controlSAB, audioPort: ap }) {
  control = new Int32Array(controlSAB);
  frame = new Uint8Array(framebufferSAB);
  disks = [{ name: "disk0", bytes: new Uint8Array(diskBytes) }];
  audioPort = ap;

  // The global the esc glue (OSGLUESC.c) calls into.
  self.workerApi = {
    InputBufferAddresses: INPUT,
    getInputValue: (addr) => Atomics.load(control, addr),
    acquireInputLock: () => Atomics.compareExchange(control, INPUT.lock, 0, 1) === 0 ? 1 : 0,
    releaseInputLock: () => Atomics.store(control, INPUT.lock, 0),

    didOpenVideo: (w, h) => {
      Atomics.store(control, INPUT.screenW, w);
      Atomics.store(control, INPUT.screenH, h);
      self.postMessage({ type: "video", w, h });
    },
    // blit(ptr, len, rect): ptr/len point at a ready RGBA buffer in the wasm
    // heap (C side already expanded 1-bit → 32-bit). Copy into the framebuffer
    // SAB and flag a new frame. len === 0 is a "no change this tick" ping.
    blit: (ptr, len /*, rect */) => {
      if (len) {
        frame.set(Module.HEAPU8.subarray(ptr, ptr + len), 0);
        Atomics.store(control, INPUT.frameReady, 1);
      }
    },

    disks: {
      open: (name) => disks.findIndex((d) => d.name === name),
      size: (id) => (disks[id] ? disks[id].bytes.length : -1),
      read: (id, ptr, start, count) => {
        Module.HEAPU8.set(disks[id].bytes.subarray(start, start + count), ptr);
        return count;
      },
      write: (id, ptr, start, count) => {
        disks[id].bytes.set(Module.HEAPU8.subarray(ptr, ptr + count), start);
        return count;
      },
      close: () => {},
      consumeDiskName: () => null, // no hot-insert in v1
    },

    didOpenAudio: (freq, format, channels) =>
      audioPort && audioPort.postMessage({ type: "open", freq, format, channels }),
    enqueueAudio: (ptr, len) => {
      if (audioPort) audioPort.postMessage({ type: "pcm", bytes: Module.HEAPU8.slice(ptr, ptr + len) });
      return len;
    },

    sleep: (ms) => {
      // Block the worker (it's allowed off the main thread). The engine calls
      // this to yield; waiting on `running` with a timeout bounds it.
      Atomics.wait(control, INPUT.running, 1, Math.max(0, ms | 0));
    },
  };

  Atomics.store(control, INPUT.running, 1);

  // eslint-disable-next-line no-undef
  importScripts(engineUrl); // defines global Module factory (classic glue)

  Module.arguments = [];
  Module.preRun = [
    () => {
      Module.FS.createDataFile("/", "rom", romBytes, true, false);
      Module.FS.createDataFile("/", "disk0", disks[0].bytes, true, true);
      const prefs = "rom /rom\ndisk /disk0\nscreen win/512/342\n";
      Module.FS.createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
    },
  ];
  Module.onExit = () => self.postMessage({ type: "exit" });
  Module.callMain([]);
}
```
NOTE: the exact `Module` bootstrapping (factory vs global, `noInitialRun`, the prefs path/format) is finalized from the **verified A3 findings** in `vendor/minivmac/README.md`. If A3 used `noInitialRun:true` + an explicit `callMain`, mirror that here. The `disks.open` name + prefs `disk`/`rom` paths must match what A3 proved.

- [ ] **Step 2: Defer runtime verification to B4**

The worker can't be unit-tested in isolation (needs SAB + the engine). It's exercised end-to-end in Task B4. Run `bunx tsc -p jsconfig.json` now to catch type errors.
Expected: no new tsc errors from this file.

- [ ] **Step 3: Commit**

```bash
git add js/wasm-worker/emulator-worker.js
git commit -m "feat(wasm-worker): worker-side workerApi host (video/disk/input/audio)

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task B3: `worker-host.js` — main-thread host + input + blit

**Files:**
- Create: `js/wasm-worker/worker-host.js`
- Create: `js/wasm-worker/keymap.js` (browser `KeyboardEvent.code` → Mac key code)
- Test: `js/wasm-worker/keymap.test.js`

**Interfaces:**
- Consumes: `protocol.js`, `keymap.js`, `emulator-worker.js` (as a module Worker), `js/audio.js` (`ensureAudio`/`getAudioCtx`).
- Produces: `startEngine({ engineUrl, canvas, romBytes, diskBytes, maxW=512, maxH=342 })` → Promise<`EngineHandle`> where `EngineHandle = { pause(), resume(), reset(), readDisk(index)→Promise<Uint8Array|null>, destroy() }`. Pointer/keyboard listeners are attached to `canvas`. `pause/resume/reset` are delivered via the control SAB / worker messages.

- [ ] **Step 1: Write the failing keymap test**

`js/wasm-worker/keymap.test.js`:
```js
import { test, expect } from "bun:test";
import { toMacKeyCode } from "./keymap.js";

test("maps common keys to Mac key codes", () => {
  expect(toMacKeyCode("KeyA")).toBe(0x00);
  expect(toMacKeyCode("Enter")).toBe(0x24);
  expect(toMacKeyCode("Space")).toBe(0x31);
  expect(toMacKeyCode("Backspace")).toBe(0x33);
});

test("returns null for unmapped keys", () => {
  expect(toMacKeyCode("F13")).toBeNull();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun test js/wasm-worker/keymap.test.js`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `keymap.js`**

Port the full `KeyboardEvent.code` → Mac ADB/MKC table from infinitemac `src/emulator/emulator-common.ts` (the `JS_CODE_TO_ADB_KEYCODE`-style map; Apache-2.0). Starter entries (extend to the full table during execution):
```js
// keymap.js — browser KeyboardEvent.code → Mac (MKC) key code for the esc
// engine. Ported from infinitemac emulator-common.ts (Apache-2.0). Mac uses
// ADB/MKC scan codes; OSGLUESC.c feeds keyCode straight to Keyboard_UpdateKeyMap2.
const MAP = {
  KeyA: 0x00, KeyS: 0x01, KeyD: 0x02, KeyF: 0x03, KeyH: 0x04, KeyG: 0x05,
  KeyZ: 0x06, KeyX: 0x07, KeyC: 0x08, KeyV: 0x09, KeyB: 0x0b, KeyQ: 0x0c,
  KeyW: 0x0d, KeyE: 0x0e, KeyR: 0x0f, KeyY: 0x10, KeyT: 0x11,
  Digit1: 0x12, Digit2: 0x13, Digit3: 0x14, Digit4: 0x15, Digit6: 0x16,
  Digit5: 0x17, Equal: 0x18, Digit9: 0x19, Digit7: 0x1a, Minus: 0x1b,
  Digit8: 0x1c, Digit0: 0x1d, BracketRight: 0x1e, KeyO: 0x1f, KeyU: 0x20,
  BracketLeft: 0x21, KeyI: 0x22, KeyP: 0x23, Enter: 0x24, KeyL: 0x25,
  KeyJ: 0x26, Quote: 0x27, KeyK: 0x28, Semicolon: 0x29, Backslash: 0x2a,
  Comma: 0x2b, Slash: 0x2c, KeyN: 0x2d, KeyM: 0x2e, Period: 0x2f,
  Tab: 0x30, Space: 0x31, Backquote: 0x32, Backspace: 0x33, Escape: 0x35,
  MetaLeft: 0x37, ShiftLeft: 0x38, CapsLock: 0x39, AltLeft: 0x3a,
  ControlLeft: 0x3b, ShiftRight: 0x38, ArrowLeft: 0x3b /* placeholder; replace from full table */,
};
export function toMacKeyCode(code) {
  return Object.prototype.hasOwnProperty.call(MAP, code) ? MAP[code] : null;
}
```
(Replace the `placeholder` arrow-key entries with the real MKC values from the ported table; the test only pins A/Enter/Space/Backspace.)

- [ ] **Step 4: Run to verify it passes**

Run: `bun test js/wasm-worker/keymap.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Implement `worker-host.js`**

```js
// worker-host.js — main-thread side of the emulator harness. Spawns the
// worker, owns the two SharedArrayBuffers, blits the framebuffer to a canvas
// on rAF, and forwards pointer/keyboard into the control SAB. Engine-agnostic:
// Mini vMac is the first caller; other engines can adopt it later.
import { INPUT, CONTROL_I32_LEN, framebufferByteLength } from "./protocol.js";
import { toMacKeyCode } from "./keymap.js";

export async function startEngine({ engineUrl, canvas, romBytes, diskBytes, maxW = 512, maxH = 342 }) {
  const controlSAB = new SharedArrayBuffer(CONTROL_I32_LEN * 4);
  const framebufferSAB = new SharedArrayBuffer(framebufferByteLength(maxW, maxH));
  const control = new Int32Array(controlSAB);
  const frame = new Uint8ClampedArray(framebufferSAB);

  const ctx = canvas.getContext("2d");
  const worker = new Worker(new URL("./emulator-worker.js", import.meta.url), { type: "module" });

  let screenW = maxW, screenH = maxH;
  let raf = 0;
  let alive = true;
  const diskWaiters = new Map();

  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "video") { screenW = m.w; screenH = m.h; canvas.width = m.w; canvas.height = m.h; }
    else if (m.type === "disk") { diskWaiters.get(m.index)?.(m.bytes); diskWaiters.delete(m.index); }
    else if (m.type === "exit") { alive = false; }
  };

  worker.postMessage(
    { type: "init", engineUrl, romBytes, diskBytes, framebufferSAB, controlSAB, audioPort: null },
    [],
  );

  // Blit loop: when the worker flagged a frame, paint it.
  const tick = () => {
    if (!alive) return;
    if (Atomics.exchange(control, INPUT.frameReady, 0)) {
      const img = new ImageData(frame.subarray(0, screenW * screenH * 4), screenW, screenH);
      ctx.putImageData(img, 0, 0);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  // Input: write under the SAB lock so the engine reads a consistent tick.
  const withLock = (fn) => {
    if (Atomics.compareExchange(control, INPUT.lock, 0, 1) !== 0) return;
    try { fn(); } finally { Atomics.store(control, INPUT.lock, 0); }
  };
  const macXY = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.round(((ev.clientX - r.left) / r.width) * screenW),
      Math.round(((ev.clientY - r.top) / r.height) * screenH),
    ];
  };
  const onMove = (ev) => withLock(() => {
    const [x, y] = macXY(ev);
    Atomics.store(control, INPUT.mousePositionX, x);
    Atomics.store(control, INPUT.mousePositionY, y);
    Atomics.store(control, INPUT.mousePositionFlag, 1);
  });
  const onBtn = (down) => withLock(() => Atomics.store(control, INPUT.mouseButtonState, down ? 1 : 0));
  const onKey = (down) => (ev) => {
    const mkc = toMacKeyCode(ev.code);
    if (mkc == null) return;
    ev.preventDefault();
    withLock(() => {
      Atomics.store(control, INPUT.keyCode, mkc);
      Atomics.store(control, INPUT.keyState, down ? 1 : 0);
      Atomics.store(control, INPUT.keyEventFlag, 1);
    });
  };
  const md = () => onBtn(true), mu = () => onBtn(false);
  const kd = onKey(true), ku = onKey(false);
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mousedown", md);
  window.addEventListener("mouseup", mu);
  canvas.tabIndex = 0;
  canvas.addEventListener("keydown", kd);
  canvas.addEventListener("keyup", ku);

  return {
    pause() { worker.postMessage({ type: "pause" }); },
    resume() { worker.postMessage({ type: "resume" }); },
    reset() { withLock(() => { Atomics.store(control, INPUT.keyCode, 0x91); Atomics.store(control, INPUT.keyState, 1); Atomics.store(control, INPUT.keyEventFlag, 1); }); },
    readDisk(index = 0) {
      return new Promise((resolve) => { diskWaiters.set(index, resolve); worker.postMessage({ type: "readDisk", index }); });
    },
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      Atomics.store(control, INPUT.running, 0);
      Atomics.notify(control, INPUT.running);
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", md);
      window.removeEventListener("mouseup", mu);
      canvas.removeEventListener("keydown", kd);
      canvas.removeEventListener("keyup", ku);
      worker.terminate();
    },
  };
}
```
NOTE: `pause`/`resume` worker messages are handled in `emulator-worker.js` — add a `pause`/`resume` case in B2's `onmessage` that toggles `Atomics.store(control, INPUT.running, …)` (and the engine's main-loop gating) once A3 reveals how the esc glue pauses; if the glue has no pause hook, gate the blit on the host side instead and document it.

- [ ] **Step 6: Typecheck + commit**

Run: `bunx tsc -p jsconfig.json` (expect clean).
```bash
git add js/wasm-worker/worker-host.js js/wasm-worker/keymap.js js/wasm-worker/keymap.test.js js/wasm-worker/emulator-worker.js
git commit -m "feat(wasm-worker): main-thread host — SAB blit + input forwarding + keymap

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task B4: End-to-end harness boot (Playwright milestone)

**Files:**
- Create (temporary harness page, committed under `scripts/`): `scripts/wasm-worker-spike.html`

**Interfaces:**
- Consumes: the full `js/wasm-worker/` harness + vendored engine/ROM/disk.
- Produces: proof the Mac boots to the Finder **through the worker harness** (replacing A3's main-thread host). This validates Milestone B before the backend is wired.

- [ ] **Step 1: Write a tiny page that calls `startEngine`**

`scripts/wasm-worker-spike.html`: a `<canvas>` + a module script that fetches the vendored ROM+disk as `ArrayBuffer`s and calls `startEngine({ engineUrl: "/vendor/minivmac/minivmac.js", canvas, romBytes, diskBytes })`.

- [ ] **Step 2: Boot under dev-server + Playwright**

Run: `python3 dev-server.py 8055`, then Playwright (`--no-sandbox`) opens `http://localhost:8055/scripts/wasm-worker-spike.html`, waits ~8s, screenshots the canvas.
Expected: the Macintosh Finder desktop renders — now driven off the main thread. Move the mouse via Playwright and confirm the Mac cursor tracks.

- [ ] **Step 3: Fix-and-retry loop**

If blank/garbled: check (a) the worker actually loaded the glue (worker console), (b) `frameReady` toggles, (c) the RGBA stride matches `screenW*4`, (d) `Atomics.wait` in `sleep` isn't deadlocking (the worker thread may not `Atomics.wait` on a value it itself must change — verify the gating word). Iterate until the Finder renders.

- [ ] **Step 4: Commit**

```bash
git add scripts/wasm-worker-spike.html
git commit -m "feat(wasm-worker): boot Mini vMac to the Finder off-main-thread via the harness

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

---

## Milestone C — Mini vMac backend + Machines integration

### Task C1: Catalog (pure data + bun test)

**Files:**
- Create: `js/apps/machines/backends/minivmac-catalog.js`
- Test: `js/apps/machines/backends/minivmac-catalog.test.js`

**Interfaces:**
- Produces: `MINIVMAC_PROFILES` — `Profile[]` (`{ id, name, description, icon, config:{rom,disk} }`), matching `backend-types.js`. Consumed by `minivmac.js`.

- [ ] **Step 1: Write the failing test**

```js
// minivmac-catalog.test.js
import { test, expect } from "bun:test";
import { MINIVMAC_PROFILES } from "./minivmac-catalog.js";

test("profiles have unique ids and required fields", () => {
  const ids = MINIVMAC_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const p of MINIVMAC_PROFILES) {
    expect(p.name).toBeTruthy();
    expect(p.icon).toMatch(/^px-/);
    expect(p.config.rom).toContain("vendor/minivmac/");
    expect(p.config.disk).toContain("vendor/minivmac/");
  }
});
```

- [ ] **Step 2: Run — verify fail.** Run: `bun test js/apps/machines/backends/minivmac-catalog.test.js` → FAIL (not found).

- [ ] **Step 3: Implement**

```js
// minivmac-catalog.js — gallery profiles for the Mini vMac backend (pure data).
export const MINIVMAC_PROFILES = [
  {
    id: "sys608",
    name: "Mac OS — System 6.0.8",
    description: "Macintosh Plus · 512×342 1-bit",
    icon: "px-computer",
    config: {
      rom: "vendor/minivmac/vMac-Plus.rom",
      disk: "vendor/minivmac/System-6.0.8.dsk",
    },
  },
];
```

- [ ] **Step 4: Run — verify pass.** `bun test js/apps/machines/backends/minivmac-catalog.test.js` → PASS.

- [ ] **Step 5: Commit**

```bash
git add js/apps/machines/backends/minivmac-catalog.js js/apps/machines/backends/minivmac-catalog.test.js
git commit -m "feat(machines): Mini vMac gallery catalog (System 6.0.8)

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task C2: Backend adapter (`minivmac.js`)

**Files:**
- Create: `js/apps/machines/backends/minivmac.js`

**Interfaces:**
- Consumes: `js/wasm-worker/worker-host.js` (`startEngine`), `minivmac-catalog.js`, `js/emscripten-slot.js` (`acquireSlot`/`releaseSlot`/`EngineBusyError`), `backend-types.js`.
- Produces: `minivmacBackend` (`Backend`): `boot(container, profile, savedState)` → `VmHandle` (`pause/resume/reset/saveState/destroy`).

- [ ] **Step 1: Implement the backend**

```js
// minivmac.js — Mini vMac (68k Mac) backend. The engine runs off the main
// thread via js/wasm-worker/; this adapter just creates the canvas, fetches
// the vendored ROM + disk (or a restored snapshot), and maps the harness
// handle onto the Machines VmHandle contract.
import { MINIVMAC_PROFILES } from "./minivmac-catalog.js";
import { startEngine } from "../../../wasm-worker/worker-host.js";
import { acquireSlot, releaseSlot } from "../../../emscripten-slot.js";
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

const ENGINE_URL = "vendor/minivmac/minivmac.js";

async function bytesOf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to load ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** @type {Backend} */
export const minivmacBackend = {
  id: "minivmac",
  label: "Mini vMac (68k Mac)",
  exclusive: true,
  catalog() {
    return MINIVMAC_PROFILES;
  },
  async boot(container, profile, savedState) {
    acquireSlot("minivmac", "Mini vMac"); // throws EngineBusyError if busy
    try {
      const canvas = document.createElement("canvas");
      canvas.className = "machines-v86-screen"; // reuse the fit/letterbox CSS
      canvas.width = 512;
      canvas.height = 342;
      container.appendChild(canvas);

      const romBytes = await bytesOf(profile.config.rom);
      const diskBytes = savedState
        ? new Uint8Array(await savedState.arrayBuffer())
        : await bytesOf(profile.config.disk);

      const engine = await startEngine({ engineUrl: ENGINE_URL, canvas, romBytes, diskBytes });

      /** @type {VmHandle} */
      return {
        pause: () => engine.pause(),
        resume: () => engine.resume(),
        reset: () => engine.reset(),
        async saveState() {
          const bytes = await engine.readDisk(0);
          return new Blob([bytes || new Uint8Array()]);
        },
        async destroy() {
          try { engine.destroy(); } catch {}
          canvas.remove();
          releaseSlot("minivmac");
        },
      };
    } catch (err) {
      releaseSlot("minivmac");
      throw err;
    }
  },
};
```
NOTE: the canvas `className` reuses `.machines-v86-screen`'s `width/height:auto !important; max-*:100%` letterbox rules — but that selector is scoped under `.machines-v86-screen canvas` in `style.css`. Add a sibling rule `.vm-screen-host > canvas.machines-v86-screen { … same letterbox … }` in Task C3, or give the canvas a wrapper `<div class="machines-v86-screen">` like v86 does. Pick the wrapper approach for consistency with v86.

- [ ] **Step 2: Typecheck.** Run: `bunx tsc -p jsconfig.json` → clean.

- [ ] **Step 3: Commit**

```bash
git add js/apps/machines/backends/minivmac.js
git commit -m "feat(machines): Mini vMac backend adapter over the worker harness

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task C3: Register the backend + wrapper CSS + gallery verification

**Files:**
- Modify: `js/apps/machines/backends/registry.js`
- Modify: `js/apps/machines/backends/registry.test.js`
- Modify: `js/apps/machines/backends/minivmac.js` (wrap canvas) + `js/apps/machines/style.css` (none needed if reusing `.machines-v86-screen` wrapper)

**Interfaces:**
- Consumes: `minivmac.js`.
- Produces: `"minivmac"` resolvable via `getBackend` and present in `GALLERY_BACKEND_IDS`, so the gallery shows the Mac tile.

- [ ] **Step 1: Update the registry test (failing)**

In `registry.test.js`, add:
```js
test("minivmac is in the gallery and resolves", async () => {
  expect(GALLERY_BACKEND_IDS).toContain("minivmac");
  const b = await getBackend("minivmac");
  expect(b.id).toBe("minivmac");
  expect(b.exclusive).toBe(true);
  expect(b.catalog().length).toBeGreaterThan(0);
});
```

- [ ] **Step 2: Run — verify fail.** Run: `bun test js/apps/machines/backends/registry.test.js` → FAIL.

- [ ] **Step 3: Wire the registry**

In `registry.js`: add to `LOADERS`: `minivmac: () => import("./minivmac.js").then((m) => m.minivmacBackend),` and change `GALLERY_BACKEND_IDS` to `["v86", "minivmac"]`.

- [ ] **Step 4: Wrap the canvas in `minivmac.js`**

Replace the bare-canvas append with the v86-style wrapper so the existing letterbox CSS applies:
```js
const screen = document.createElement("div");
screen.className = "machines-v86-screen";
const canvas = document.createElement("canvas");
canvas.width = 512; canvas.height = 342;
screen.appendChild(canvas);
container.appendChild(screen);
```
and in `destroy()` call `screen.remove()` instead of `canvas.remove()`.

- [ ] **Step 5: Run — verify pass.** Run: `bun test js/apps/machines/backends/registry.test.js` → PASS.

- [ ] **Step 6: Playwright — pick the tile and boot**

Drive the app (dev-server + `--no-sandbox`): open Machines → New → the gallery now shows a "Mac OS — System 6.0.8" tile → select → OK → the VM window boots the Finder. Screenshot.

- [ ] **Step 7: Commit**

```bash
git add js/apps/machines/backends/registry.js js/apps/machines/backends/registry.test.js js/apps/machines/backends/minivmac.js
git commit -m "feat(machines): register Mini vMac backend in the gallery

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task C4: Persistence round-trip

**Files:**
- Modify: `js/wasm-worker/emulator-worker.js` (ensure `readDisk` returns live bytes — already implemented in B2; verify) — no new code if B2 is correct.

**Interfaces:**
- Consumes: `saveState()` (C2) → `engine.readDisk(0)` (B3) → worker `readDisk` (B2).
- Produces: a disk snapshot Blob that, fed back as `savedState`, restores the guest's desktop.

- [ ] **Step 1: Playwright round-trip check**

Boot the Mac, create a change that persists to disk (e.g. drag an icon / create a folder on the desktop), power off (triggers `saveState` → `store.js` persists), reload the page, boot the same VM, confirm the change survived. Screenshot before/after.

- [ ] **Step 2: If it fails**, verify `disks.write` is actually mutating the in-worker `bytes` and that `readDisk` slices the SAME array (not the pristine original). Fix in `emulator-worker.js`.

- [ ] **Step 3: Commit** (only if code changed)

```bash
git add js/wasm-worker/emulator-worker.js
git commit -m "fix(wasm-worker): persist guest disk writes across power cycles

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

### Task C5: Audio (or ship muted)

**Files:**
- Create: `js/wasm-worker/audio-bridge.js`
- Modify: `js/wasm-worker/worker-host.js` (create the worklet, pass `audioPort` to the worker init)

**Interfaces:**
- Consumes: `js/audio.js` (`ensureAudio`, `getAudioCtx`), the worker's `enqueueAudio`/`didOpenAudio` (B2).
- Produces: audible Mac sound. If risky, SKIP and ship muted — flag it.

- [ ] **Step 1: Implement the worklet bridge**

`audio-bridge.js`: an `AudioWorkletProcessor` that ring-buffers PCM posted from the worker (`didOpenAudio` sets freq/format/channels; `enqueueAudio` posts bytes) and plays it. Wire a `MessageChannel` so the worker's `audioPort` is the worklet's port; pass `audioPort` in the B3 `worker.postMessage("init", …, [audioPort2])` transfer list (replace the `audioPort: null` placeholder from B2/B3).

- [ ] **Step 2: Verify audibly** under Playwright headed (`xvfb-run`) or accept muted-v1.

- [ ] **Step 3: Commit**

```bash
git add js/wasm-worker/audio-bridge.js js/wasm-worker/worker-host.js
git commit -m "feat(wasm-worker): Mac audio via an AudioWorklet bridge

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_011HH9faHfnNKigDzMLqcfxZ"
```

---

## Milestone D — Ship

### Task D1: Screenshots, gates, PR

- [ ] **Step 1: Capture committed screenshots**

Per CLAUDE.md: save `.screenshots/worktree-machines-vm-app/minivmac-finder.{png,md}` (gallery tile + booted Finder), each with a sidecar `.md`. Mac backend is NEW UI → after-only.

- [ ] **Step 2: Run all four gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all green. `bun run format` to auto-fix if needed.

- [ ] **Step 3: Surface screenshots to Eric** via `SendUserFile`.

- [ ] **Step 4: Open the PR**

PR body embeds the booted-Finder screenshot via the `blob/<full-sha>/<path>?raw=true` form; footnote the sidecar; describe the harness + backend; note the existing-engine migration as deferred follow-up. Open against `main`.

---

## Self-Review

**Spec coverage:** worker harness (B1–B4) ✓; Mini vMac backend (C1–C3) ✓; vendored engine/ROM/disk (A1–A2) ✓; CORS/vendoring rationale → A2/Global Constraints ✓; persistence parity (C4) ✓; fixed-size window → C2/C3 reuse `fitWindowToGuest` + letterbox CSS ✓; audio (C5) ✓; `exclusive`/slot (C2) ✓; icon `px-computer` (C1) ✓; testing split bun-vs-Playwright ✓; de-risk-first via A3 + B4 ✓. Existing-engine migration is explicitly out of scope (Non-goals) — no task, by design.

**Placeholder scan:** The two `NOTE:`s (Module bootstrapping in B2, pause/resume in B3) defer to the *verified A3 findings* — these are real, bounded "confirm against the proof you captured" instructions, not vague TODOs. The keymap starter table is explicitly "extend from the ported full table"; the test only pins the four keys it asserts. Acceptable.

**Type consistency:** `startEngine` returns `{pause,resume,reset,readDisk,destroy}` (B3) — consumed verbatim in C2. `VmHandle` = `{pause,resume,reset,saveState,destroy}` (backend-types.js) — C2 produces exactly that. `INPUT`/`CONTROL_I32_LEN`/`framebufferByteLength` defined in B1, imported in B2/B3. `toMacKeyCode(code)→number|null` defined B3, used B3. `MINIVMAC_PROFILES` shape (C1) matches `Profile`. Consistent.
