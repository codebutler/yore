# Machines — VM Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `machines`, a VirtualBox-style VM manager app for pc: a persistent library of VMs you add from an OS gallery and boot into per-VM windows, running on the v86 (x86) backend behind a pluggable backend interface.

**Architecture:** A singleton "manager" window owns the library list + a New→gallery flow; booting a VM opens a per-VM `instanceKey` window hosting a backend-rendered screen. All emulator specifics live behind a `Backend` interface (`catalog()` + `boot()→VmHandle`); v1 registers two backends — `v86` (real) and `mock` (test-only, no network). VM records + state snapshots persist in an app-owned IndexedDB (`yore-machines`). OS disk images are fetched at boot from the v86 author's image repo (`copy/images` via `raw.githubusercontent.com`, which is COEP-safe), following the WASM-4 remote-content precedent.

**Tech Stack:** Vanilla ES modules (no build step), v86 (vendored under `vendor/v86/`, BSD-2), native IndexedDB, `bun test` for pure logic, Playwright for the shell. Spec: `docs/superpowers/specs/2026-06-21-machines-vm-app-design.md`.

## Global Constraints

- **No build step.** Vanilla ES modules served statically. App lives in `js/apps/machines/`.
- **No remote dependencies EXCEPT OS disk images.** The v86 engine, BIOS, app code, and the profile catalog are vendored/same-origin. Only OS image *bytes* are fetched remotely (`raw.githubusercontent.com/copy/images`), at boot — the documented exception, modeled on `js/apps/wasm4/`.
- **Cross-origin isolation (COEP `require-corp`).** A cross-origin fetch is blocked unless the response carries CORS (`Access-Control-Allow-Origin`) or CORP. The chosen mirror (`raw.githubusercontent.com`) sends BOTH `ACAO:*` and `CORP:cross-origin` (controller-verified), so v86's own internal image fetch succeeds. (copy.sh was rejected — it sends no CORS headers.)
- **Shadow DOM isolation.** Every window body renders in a shadow root. App `style.css` uses bare selectors and is passed via `styles: [importCss(import.meta.url, "./style.css")]`. Query body via the `root` handed to `setup(win, root)` — never `win.querySelector`.
- **UI primitives only.** `yore-toolbar`/`yore-statusbar`/`yore-empty`; `confirmDialog`/`promptDialog` from `js/dialog.js` (never `window.alert/confirm`); `paintGlyph`/`px-*` glyphs (never emoji/text); `.is-selected` for row selection; `cursor: var(--cursor-*)` never bare keywords.
- **Factory pattern.** `export function create()` returns `{ show, hide, isVisible, onQuit }`. No module-level mutable state — all state inside the closure.
- **Naming:** app id `machines`, label `"Machines"`. Network-visible ids use `cb` (here: IndexedDB name `yore-machines`).
- **CI gates (run all four before PR):** `bun run lint && bun run format:check && bun run typecheck && bun test`. Lint tolerates zero warnings.
- **No `git add -A`.** Stage explicit paths only. Commit messages: conventional style, end with the Co-Authored-By + Claude-Session trailers from CLAUDE.md.

---

## File Structure

```
js/apps/machines/
  manifest.js              pure-data manifest (label, icon, description, keywords, module thunk)
  index.js                 create() factory — owns manager + per-VM windows, onQuit
  manager.js               manager window body: library list, gallery, toolbar wiring
  vm-window.js             per-VM display window: mounts screen container, drives VmHandle, toolbar
  store.js                 IndexedDB (yore-machines) + pure record helpers (dedupeName, makeVmRecord)
  store.test.js            bun test for the pure helpers
  backends/
    backend-types.js       JSDoc typedefs: Profile, VmHandle, Backend
    registry.js            getBackend(id) / listBackends() / GALLERY_BACKENDS
    registry.test.js       backend-interface conformance + catalog shape
    v86.js                 v86 backend (catalog + boot→VmHandle)
    v86-catalog.js         pure data: v86 Profile[] (image URLs via copy/images mirror)
    v86-catalog.test.js    bun test: profile shape + unique ids
    mock.js                test/screenshot backend (static canvas, no network)
  template.html            manager body + per-VM body templates
  style.css                bare-selector sheet, adopted into the shadow root

vendor/v86/                libv86.js + v86.wasm + bios/seabios.bin + bios/vgabios.bin (BSD-2)

js/app-registry.js         MODIFY: import machinesManifest + add to APPS
```

---

## Task 1: Vendor v86 engine + CORS-safe image catalog

**Why first:** the entire app is dead if the OS images won't load under COEP `require-corp`. The controller already de-risked this (copy.sh rejected, `copy/images` mirror confirmed); this task vendors the engine and lands the confirmed catalog as data.

**Files:**
- Create: `vendor/v86/libv86.js`, `vendor/v86/v86.wasm`, `vendor/v86/bios/seabios.bin`, `vendor/v86/bios/vgabios.bin`
- Create: `vendor/v86/SOURCE.md` (provenance, per `.claude/rules/vendoring.md`)
- Create: `js/apps/machines/backends/v86-catalog.js`
- Create: `js/apps/machines/backends/v86-catalog.test.js`

**Interfaces:**
- Produces: `v86-catalog.js` default export `V86_PROFILES: Profile[]` where each `Profile = { id, name, description, icon, config }` and `config` is a v86-shaped object `{ memory_size, vga_memory_size, boot, image: { kind: "fda"|"cdrom"|"hda", url, size?, async? } }`.

**RESOLVED upstream (controller did the de-risk — do NOT re-investigate the mirror):**
The original plan targeted copy.sh, but **copy.sh sends no CORS headers**, so its images are blocked under COEP `require-corp`. The controller verified an alternative: **the v86 author's own image repo `copy/images`, fetched via `raw.githubusercontent.com`**, sends `access-control-allow-origin: *` AND `cross-origin-resource-policy: cross-origin` (fully COEP-safe) and returns real image bytes. Base URL: `https://raw.githubusercontent.com/copy/images/master/<file>`. Confirmed free images (size): `freedos722.img` (737280), `kolibri.img` (1474560), `linux.iso` (5666816), `openbsd.img` (1474560). (`msdos.img`/`windows101.img` exist too but are MS-copyright — exclude.) Use exactly these four for v1.

- [ ] **Step 1: Vendor the v86 runtime.** Obtain the prebuilt v86 release artifacts (BSD-2 licensed) — `libv86.js`, `v86.wasm`, and the SeaBIOS/VGABIOS blobs from the v86 project's `build/` output (GitHub `copy/v86`, `build/` directory of a release — `curl` the raw files). Place them at the paths above. Write `vendor/v86/SOURCE.md` recording the upstream repo, version/commit, license (BSD-2), and that these are prebuilt (not hand-edited), following the format of `vendor/emulatorjs/SOURCE.md`. NOTE: only the engine + BIOS are vendored — the OS *images* are fetched at boot from the mirror above (the documented remote-content exception, modeled on `js/apps/wasm4/`).

- [ ] **Step 2: Re-confirm the mirror loads under COEP isolation** (cheap sanity check — the controller already verified via curl; this confirms it through a real browser fetch). Create a throwaway `scripts/v86-cors-probe.html`:

```html
<!doctype html>
<meta charset="utf-8" />
<body>
  <pre id="out">probing…</pre>
  <script type="module">
    const out = document.getElementById("out");
    const base = "https://raw.githubusercontent.com/copy/images/master/";
    for (const f of ["freedos722.img", "kolibri.img", "linux.iso", "openbsd.img"]) {
      try {
        const r = await fetch(base + f);
        const buf = await r.arrayBuffer();
        out.textContent += `\nOK   ${f}  (${r.status}, ${buf.byteLength} bytes)`;
      } catch (e) {
        out.textContent += `\nFAIL ${f}  ${e.message}`;
      }
    }
  </script>
</body>
```
Serve under isolation (`dev-server.py` sends `COOP: same-origin` + `COEP: require-corp`) and probe:
```bash
python3 dev-server.py 8011 &
bun add -D playwright >/dev/null 2>&1; bunx playwright install chromium >/dev/null 2>&1
node -e '
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const p = await b.newPage();
  await p.goto("http://localhost:8011/scripts/v86-cors-probe.html");
  await p.waitForTimeout(10000);
  console.log(await p.locator("#out").textContent());
  await b.close();
})();'
```
Expected: four `OK` lines with the byte counts above. (If any line is `FAIL`, drop that one image from the catalog in Step 3 — but the controller confirmed all four via curl, so failures here would indicate a COEP/browser-mode nuance, not a dead host.)

- [ ] **Step 3: Write `v86-catalog.js`** with these exact four profiles. Image `kind`: floppies (`freedos722`, `kolibri`, `openbsd`) → `fda`; `linux.iso` → `cdrom`. Use `px-*` glyphs that exist in `css/icons.css` (verify each — `px-dosbox`, `px-linux` exist; pick sensible existing glyphs for KolibriOS/OpenBSD, e.g. `px-monitor`).

```js
// v86-catalog.js — pure data: the v86 backend's gallery profiles. OS images
// are fetched at boot from the v86 author's image repo (copy/images) via
// raw.githubusercontent.com — COEP-safe (ACAO:* + CORP:cross-origin). This
// is the documented remote-content exception, modeled on js/apps/wasm4/.
// `config` is consumed only by v86.js.
/** @typedef {import("./backend-types.js").Profile} Profile */

const MIRROR = "https://raw.githubusercontent.com/copy/images/master/";

/** @type {Profile[]} */
export const V86_PROFILES = [
  {
    id: "freedos",
    name: "FreeDOS",
    description: "FreeDOS on a 720K boot floppy — a C:\\> prompt.",
    icon: "px-dosbox",
    config: {
      memory_size: 32 * 1024 * 1024,
      vga_memory_size: 2 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "freedos722.img" },
    },
  },
  {
    id: "kolibri",
    name: "KolibriOS",
    description: "KolibriOS — a tiny assembly-written GUI OS on a 1.44M floppy.",
    icon: "px-monitor",
    config: {
      memory_size: 64 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "kolibri.img" },
    },
  },
  {
    id: "linux",
    name: "Linux",
    description: "A small Linux live CD (boots to a shell).",
    icon: "px-linux",
    config: {
      memory_size: 128 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "cdrom",
      image: { kind: "cdrom", url: MIRROR + "linux.iso" },
    },
  },
  {
    id: "openbsd",
    name: "OpenBSD",
    description: "OpenBSD on a 1.44M boot floppy.",
    icon: "px-monitor",
    config: {
      memory_size: 64 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "openbsd.img" },
    },
  },
];

export default V86_PROFILES;
```

- [ ] **Step 4: Write the catalog shape test.**

```js
// v86-catalog.test.js
import { test, expect } from "bun:test";
import { V86_PROFILES } from "./v86-catalog.js";

test("every profile has the required Profile fields", () => {
  for (const p of V86_PROFILES) {
    expect(typeof p.id).toBe("string");
    expect(p.id.length).toBeGreaterThan(0);
    expect(typeof p.name).toBe("string");
    expect(typeof p.description).toBe("string");
    expect(p.icon).toMatch(/^px-/);
    expect(["fda", "cdrom", "hda"]).toContain(p.config.image.kind);
    expect(p.config.image.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
  }
});

test("profile ids are unique", () => {
  const ids = V86_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
});
```

- [ ] **Step 5: Run the test.** Run: `bun test js/apps/machines/backends/v86-catalog.test.js`. Expected: PASS.

- [ ] **Step 6: Clean up + commit.** Delete `scripts/v86-cors-probe.html` (it was a probe).
```bash
git add vendor/v86 js/apps/machines/backends/v86-catalog.js js/apps/machines/backends/v86-catalog.test.js
git commit -m "feat(machines): vendor v86 engine + CORS-safe image catalog (copy/images mirror)
<trailers>"
```

---

## Task 2: Persistence store (`store.js`) — pure helpers + IndexedDB

**Files:**
- Create: `js/apps/machines/store.js`
- Create: `js/apps/machines/store.test.js`

**Interfaces:**
- Produces (pure, tested): `dedupeName(base: string, taken: string[]) → string`; `makeVmRecord({ name, backendId, profileId }, now: number) → VmRecord` where `VmRecord = { id, name, backendId, profileId, createdAt, lastBootedAt: null }`.
- Produces (IndexedDB, used by manager/index): `listVms() → Promise<VmRecord[]>`, `createVm({ name, backendId, profileId }) → Promise<VmRecord>`, `renameVm(id, name) → Promise<void>`, `deleteVm(id) → Promise<void>`, `saveSnapshot(vmId, blob: Blob) → Promise<void>`, `loadSnapshot(vmId) → Promise<Blob|undefined>`, `deleteSnapshot(vmId) → Promise<void>`, `markBooted(id, now) → Promise<void>`.
- Note: `id` is generated with `crypto.randomUUID()` (available in browser; in `bun test` only the pure helpers run, and `makeVmRecord` takes `id` via an injected generator — see below — so no `crypto`/`indexedDB` at module load).

- [ ] **Step 1: Write the failing test for the pure helpers.**

```js
// store.test.js
import { test, expect } from "bun:test";
import { dedupeName, makeVmRecord } from "./store.js";

test("dedupeName returns base when free", () => {
  expect(dedupeName("FreeDOS", [])).toBe("FreeDOS");
});

test("dedupeName appends the first free counter", () => {
  expect(dedupeName("FreeDOS", ["FreeDOS"])).toBe("FreeDOS 2");
  expect(dedupeName("FreeDOS", ["FreeDOS", "FreeDOS 2"])).toBe("FreeDOS 3");
});

test("makeVmRecord builds a full record", () => {
  const rec = makeVmRecord(
    { name: "FreeDOS", backendId: "v86", profileId: "freedos" },
    1000,
    () => "fixed-id",
  );
  expect(rec).toEqual({
    id: "fixed-id",
    name: "FreeDOS",
    backendId: "v86",
    profileId: "freedos",
    createdAt: 1000,
    lastBootedAt: null,
  });
});
```

- [ ] **Step 2: Run it to confirm it fails.** Run: `bun test js/apps/machines/store.test.js`. Expected: FAIL (`dedupeName`/`makeVmRecord` not exported). **Module must import cleanly headless** — so `store.js` must not touch `indexedDB`/`crypto` at top level.

- [ ] **Step 3: Implement `store.js`.** Pure helpers at top (no side effects at module load), IndexedDB wrapper below, following the `js/apps/buzz/storage.js` idiom (`openDb`/`tx`/`reqP`).

```js
// store.js — persistence for Machines. Pure record helpers (bun-tested)
// + an IndexedDB wrapper (yore-machines): `vms` holds metadata, `snapshots`
// holds each VM's saved machine state Blob. Mirrors js/apps/buzz/storage.js.

// ── Pure helpers (no indexedDB/crypto at module load) ────────────────
export function dedupeName(base, taken) {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function makeVmRecord({ name, backendId, profileId }, now, genId = () => crypto.randomUUID()) {
  return { id: genId(), name, backendId, profileId, createdAt: now, lastBootedAt: null };
}

// ── IndexedDB (yore-machines) ──────────────────────────────────────────
const DB_NAME = "yore-machines";
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("vms")) db.createObjectStore("vms", { keyPath: "id" });
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots"); // key = vmId
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode = "readonly") {
  return openDb().then((db) => db.transaction(store, mode).objectStore(store));
}
function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listVms() {
  return reqP((await tx("vms")).getAll());
}
export async function createVm({ name, backendId, profileId }) {
  const taken = (await listVms()).map((v) => v.name);
  const rec = makeVmRecord({ name: dedupeName(name, taken), backendId, profileId }, Date.now());
  await reqP((await tx("vms", "readwrite")).put(rec));
  return rec;
}
export async function renameVm(id, name) {
  const store = await tx("vms", "readwrite");
  const rec = await reqP(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, name }));
}
export async function markBooted(id, now) {
  const store = await tx("vms", "readwrite");
  const rec = await reqP(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, lastBootedAt: now }));
}
export async function deleteVm(id) {
  await reqP((await tx("vms", "readwrite")).delete(id));
  await deleteSnapshot(id);
}
export async function saveSnapshot(vmId, blob) {
  await reqP((await tx("snapshots", "readwrite")).put(blob, vmId));
}
export async function loadSnapshot(vmId) {
  return reqP((await tx("snapshots")).get(vmId));
}
export async function deleteSnapshot(vmId) {
  await reqP((await tx("snapshots", "readwrite")).delete(vmId));
}
```

- [ ] **Step 4: Run the test to confirm it passes.** Run: `bun test js/apps/machines/store.test.js`. Expected: PASS.

- [ ] **Step 5: Commit.**
```bash
git add js/apps/machines/store.js js/apps/machines/store.test.js
git commit -m "feat(machines): persistence store (yore-machines IndexedDB + pure helpers)
<trailers>"
```

---

## Task 3: Backend interface + registry + mock backend

**Files:**
- Create: `js/apps/machines/backends/backend-types.js`
- Create: `js/apps/machines/backends/mock.js`
- Create: `js/apps/machines/backends/registry.js`
- Create: `js/apps/machines/backends/registry.test.js`

**Interfaces:**
- Produces: `backend-types.js` JSDoc typedefs (`Profile`, `VmHandle`, `Backend`).
- Produces: `registry.js` → `getBackend(id) → Backend`, `listBackends() → Backend[]`, `GALLERY_BACKENDS → Backend[]` (production gallery — excludes `mock`).
- Consumes: `v86-catalog.js` `V86_PROFILES` (Task 1). NOTE: v86 backend itself is Task 4 — to avoid a forward dependency, `registry.js` lazy-imports v86 so this task is testable standalone (see Step 3).

- [ ] **Step 1: Write `backend-types.js`** (JSDoc only; no runtime code).

```js
// backend-types.js — the contract every Machines backend implements.
// The manager/index never see emulator specifics; they only call
// catalog() + boot() and use the returned VmHandle.

/** @typedef {Object} Profile
 *  @property {string} id            stable gallery key
 *  @property {string} name          display name
 *  @property {string} description   one-line gallery blurb
 *  @property {string} icon          px-* glyph class
 *  @property {Object} config        backend-private boot config
 */

/** @typedef {Object} VmHandle
 *  @property {() => void} pause
 *  @property {() => void} resume
 *  @property {() => void} reset
 *  @property {() => Promise<Blob>} saveState   snapshot for persistence
 *  @property {() => Promise<void>} destroy     full power-off teardown
 */

/** @typedef {Object} Backend
 *  @property {string} id
 *  @property {string} label
 *  @property {boolean} exclusive   true => only one running instance (acquire emscripten-slot)
 *  @property {() => Profile[]} catalog
 *  @property {(container: HTMLElement, profile: Profile, savedState?: Blob) => Promise<VmHandle>} boot
 */

export {};
```

- [ ] **Step 2: Write the `mock` backend.** Renders a static placeholder so the whole shell is testable without v86 or the network.

```js
// mock.js — test/screenshot backend. No network, no wasm: paints a static
// "MOCK VM" canvas so Playwright can exercise the manager + VM-window shell
// deterministically. Hidden from the production gallery (see registry.js).
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

/** @type {Backend} */
export const mockBackend = {
  id: "mock",
  label: "Mock",
  exclusive: false,
  catalog() {
    return [
      { id: "mock-os", name: "Mock OS", description: "A fake VM for tests.", icon: "px-monitor", config: {} },
    ];
  },
  async boot(container, profile) {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    canvas.className = "machines-mock-canvas";
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = "#3f6";
    ctx.font = "16px monospace";
    ctx.fillText(`MOCK VM: ${profile.name}`, 12, 30);
    container.appendChild(canvas);
    let paused = false;
    return {
      pause() { paused = true; canvas.style.opacity = "0.5"; },
      resume() { paused = false; canvas.style.opacity = "1"; },
      reset() { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 320, 200); ctx.fillStyle = "#3f6"; ctx.fillText(`MOCK VM: ${profile.name}`, 12, 30); },
      async saveState() { return new Blob([new Uint8Array([paused ? 1 : 0])]); },
      async destroy() { canvas.remove(); },
    };
  },
};
```

- [ ] **Step 3: Write `registry.js`** (lazy-imports v86 so this task stands alone).

```js
// registry.js — maps backend id -> Backend. v86 is lazy-imported so the
// rest of the app (and tests) don't pull the engine in eagerly.
import { mockBackend } from "./mock.js";
/** @typedef {import("./backend-types.js").Backend} Backend */

const LOADERS = {
  v86: () => import("./v86.js").then((m) => m.v86Backend),
  mock: () => Promise.resolve(mockBackend),
};

/** @type {Record<string, Backend>} */
const cache = { mock: mockBackend };

/** Resolve a backend by id (async — v86 loads on first use). */
export async function getBackend(id) {
  if (cache[id]) return cache[id];
  const loader = LOADERS[id];
  if (!loader) throw new Error(`Unknown backend: ${id}`);
  cache[id] = await loader();
  return cache[id];
}

/** Backend ids offered in the production gallery (mock excluded). */
export const GALLERY_BACKEND_IDS = ["v86"];
```

- [ ] **Step 4: Write the conformance test** (tests `mock` directly — no DOM-free issue since `boot` isn't called; v86 stays out of `bun test` because it needs the browser).

```js
// registry.test.js
import { test, expect } from "bun:test";
import { mockBackend } from "./mock.js";

function assertBackendShape(b) {
  expect(typeof b.id).toBe("string");
  expect(typeof b.label).toBe("string");
  expect(typeof b.exclusive).toBe("boolean");
  expect(typeof b.catalog).toBe("function");
  expect(typeof b.boot).toBe("function");
  for (const p of b.catalog()) {
    expect(typeof p.id).toBe("string");
    expect(typeof p.name).toBe("string");
    expect(typeof p.description).toBe("string");
    expect(p.icon).toMatch(/^px-/);
  }
}

test("mock backend conforms to the Backend interface", () => {
  assertBackendShape(mockBackend);
});
```

- [ ] **Step 5: Run the test.** Run: `bun test js/apps/machines/backends/registry.test.js`. Expected: PASS.

- [ ] **Step 6: Commit.**
```bash
git add js/apps/machines/backends/backend-types.js js/apps/machines/backends/mock.js js/apps/machines/backends/registry.js js/apps/machines/backends/registry.test.js
git commit -m "feat(machines): backend interface, registry, and mock backend
<trailers>"
```

---

## Task 4: v86 backend (`v86.js`)

**Files:**
- Create: `js/apps/machines/backends/v86.js`

**Interfaces:**
- Consumes: `V86_PROFILES` from `v86-catalog.js` (Task 1); the vendored `vendor/v86/libv86.js` global `V86`.
- Produces: `v86Backend: Backend` (imported lazily by `registry.js`, Task 3).

- [ ] **Step 1: Implement `v86.js`.** Loads `libv86.js` once (classic script → `window.V86`), then `boot()` constructs a V86 instance bound to the container's `<div>`+`<canvas>` children, returning a `VmHandle`. v86 fetches the image URL itself (the COEP-safe cross-origin fetch verified in Task 1).

```js
// v86.js — the v86 (x86) backend. The engine + BIOS are vendored under
// vendor/v86/; OS disk images are fetched at boot from the copy/images repo
// via raw.githubusercontent.com (COEP-safe) — the documented remote-content
// exception; see js/apps/wasm4/ for the same pattern. v86 is plain JS+wasm,
// so it does NOT use emscripten-slot:
// exclusive = false (multiple VMs may run at once).
import { V86_PROFILES } from "./v86-catalog.js";
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

let scriptPromise = null;
function loadV86() {
  return (scriptPromise ??= new Promise((resolve, reject) => {
    if (window.V86) return resolve();
    const s = document.createElement("script");
    s.src = "vendor/v86/libv86.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load vendor/v86/libv86.js"));
    document.head.appendChild(s);
  }));
}

// Map a catalog image descriptor to v86's image-config key.
function imageConfig(image) {
  const desc = { url: image.url, async: image.async ?? image.kind === "hda" };
  if (image.size != null) desc.size = image.size;
  return { [image.kind]: desc };
}

/** @type {Backend} */
export const v86Backend = {
  id: "v86",
  label: "v86 (x86 PC)",
  exclusive: false,
  catalog() {
    return V86_PROFILES;
  },
  async boot(container, profile, savedState) {
    await loadV86();
    // v86 needs a screen_container holding a text <div> and a graphical <canvas>.
    const screen = document.createElement("div");
    screen.className = "machines-v86-screen";
    const textDiv = document.createElement("div");
    textDiv.style.whiteSpace = "pre";
    textDiv.style.font = "14px monospace";
    const canvas = document.createElement("canvas");
    screen.append(textDiv, canvas);
    container.appendChild(screen);

    const c = profile.config;
    const emulator = new window.V86({
      wasm_path: "vendor/v86/v86.wasm",
      bios: { url: "vendor/v86/bios/seabios.bin" },
      vga_bios: { url: "vendor/v86/bios/vgabios.bin" },
      screen_container: screen,
      memory_size: c.memory_size,
      vga_memory_size: c.vga_memory_size,
      boot_order: c.boot === "fda" ? 0x123 : undefined,
      autostart: true,
      ...imageConfig(c.image),
    });

    if (savedState) {
      const buf = await savedState.arrayBuffer();
      await emulator.restore_state(buf);
    }

    /** @type {VmHandle} */
    return {
      pause() { emulator.stop(); },
      resume() { emulator.run(); },
      reset() { emulator.restart(); },
      async saveState() {
        const buf = await emulator.save_state();
        return new Blob([buf]);
      },
      async destroy() {
        try { emulator.stop(); } catch {}
        try { emulator.destroy?.(); } catch {}
        screen.remove();
      },
    };
  },
};
```

- [ ] **Step 2: Typecheck.** Run: `bunx tsc -p jsconfig.json`. Expected: no new errors from `js/apps/machines/`. (`window.V86` is untyped — if tsc complains, add a local `/** @type {any} */` cast on the `new window.V86(...)` line, matching how other vendored-global apps cast.)

- [ ] **Step 3: Commit.**
```bash
git add js/apps/machines/backends/v86.js
git commit -m "feat(machines): v86 backend (boot/pause/reset/snapshot/destroy)
<trailers>"
```

---

## Task 5: Manifest, registry wiring, manager window shell

**Files:**
- Create: `js/apps/machines/manifest.js`
- Create: `js/apps/machines/template.html`
- Create: `js/apps/machines/style.css`
- Create: `js/apps/machines/manager.js`
- Create: `js/apps/machines/index.js`
- Modify: `js/app-registry.js` (add import + APPS entry)

**Interfaces:**
- Consumes: `store.js` `listVms`/`createVm`/`deleteVm` (Task 2); `backends/registry.js` (Task 3).
- Produces: `create()` returning `{ show, hide, isVisible, onQuit }`; `manager.js` `renderLibrary(root, { vms, onSelect, onAction })` + `selectedVmId(root)`. VM booting is wired in Task 7 (this task lands the library + toolbar; New/boot are stubbed to `console.log` until Tasks 6/7).

- [ ] **Step 1: Write `manifest.js`** (pure data, mirrors `js/apps/calc/manifest.js`).

```js
export const manifest = {
  label: "Machines",
  kind: "app",
  category: "system",
  icon: "px-monitor",
  description: "Run virtual machines — a library of guest OSes (x86 via v86).",
  keywords: ["vm", "virtual", "machine", "emulator", "virtualbox", "vmware", "v86", "x86", "os"],
  module: () => import("./index.js"),
};
```

- [ ] **Step 2: Wire into the registry.** In `js/app-registry.js`, add next to the other emulator manifest imports (near `wasm4Manifest`):

```js
import { manifest as machinesManifest } from "./apps/machines/manifest.js";
```
and add to the `APPS` object (place it near other system/tool apps):
```js
  machines: machinesManifest,
```

- [ ] **Step 3: Write `template.html`** with two templates — the manager body and the per-VM body (Task 7 uses the second).

```html
<template id="tpl-machines-manager">
  <yore-toolbar class="machines-toolbar">
    <button data-act="new" data-tooltip="New VM"><span class="px-icon px-plus"></span></button>
    <button data-act="start" data-tooltip="Start"><span class="px-icon px-play"></span></button>
    <button data-act="poweroff" data-tooltip="Power Off"><span class="px-icon px-power"></span></button>
    <button data-act="remove" data-tooltip="Remove"><span class="px-icon px-trash"></span></button>
  </yore-toolbar>
  <div class="machines-body">
    <ul class="machines-list" hidden></ul>
    <yore-empty class="machines-empty">No virtual machines yet — click New.</yore-empty>
    <div class="machines-gallery" hidden></div>
  </div>
  <yore-statusbar class="machines-status yore-selectable"></yore-statusbar>
</template>

<template id="tpl-machines-vm">
  <yore-toolbar class="vm-toolbar">
    <button data-act="pause" data-tooltip="Pause"><span class="px-icon px-pause"></span></button>
    <button data-act="reset" data-tooltip="Reset"><span class="px-icon px-refresh"></span></button>
    <button data-act="poweroff" data-tooltip="Power Off"><span class="px-icon px-power"></span></button>
  </yore-toolbar>
  <div class="vm-screen-host"></div>
  <yore-statusbar class="vm-status"></yore-statusbar>
</template>
```
NOTE: confirm each `px-*` class exists in `css/icons.css`; if `px-power`/`px-refresh` are absent, substitute an existing glyph or add one to `img/icons/yore/` per `.claude/rules/icons.md` (one icon = one meaning per toolbar).

- [ ] **Step 4: Write `style.css`** (bare selectors — the shadow root is the scope). Minimum: list rows, `.is-selected`, gallery grid, screen host. Pull colors from tokens (`--bg-window`, `rgb(var(--c-accent) / …)`); cursors via `var(--cursor-pointer)`.

```css
.machines-body { overflow: auto; height: 100%; }
.machines-list { list-style: none; margin: 0; padding: 0; }
.machines-list li { display: flex; gap: 8px; align-items: center; padding: 6px 10px; cursor: var(--cursor-pointer); border-bottom: 1px solid rgb(var(--c-fg) / 0.08); }
.machines-list li.is-selected { background: rgb(var(--c-accent) / 0.18); }
.machines-vm-name { flex: 1; }
.machines-vm-status { opacity: 0.6; font-size: 0.85em; }
.machines-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; padding: 12px; }
.machines-tile { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px; border: 1px solid rgb(var(--c-fg) / 0.15); background: var(--bg-button); cursor: var(--cursor-pointer); }
.machines-tile:hover { background: rgb(var(--c-accent) / 0.12); }
.vm-screen-host { display: flex; justify-content: center; align-items: center; background: #000; overflow: hidden; }
.machines-v86-screen canvas, .machines-mock-canvas { display: block; image-rendering: pixelated; }
```

- [ ] **Step 5: Write `manager.js`** — pure-ish DOM renderers for the library list.

```js
// manager.js — manager-window body rendering: the VM library list and the
// status line. Booting/gallery live in index.js (Task 7) / gallery (Task 6);
// this module just paints rows and reports selection + clicked actions.
import { paintGlyph } from "../../icon-glyph.js";

/** Render the library list (or show the empty placeholder). */
export function renderLibrary(root, { vms, runningIds, selectedId, onSelect }) {
  const list = root.querySelector(".machines-list");
  const empty = root.querySelector(".machines-empty");
  list.innerHTML = "";
  const has = vms.length > 0;
  list.hidden = !has;
  empty.hidden = has;
  for (const vm of vms) {
    const li = document.createElement("li");
    li.dataset.id = vm.id;
    li.classList.toggle("is-selected", vm.id === selectedId);
    const icon = document.createElement("span");
    paintGlyph(icon, { cls: "px-monitor" });
    const name = document.createElement("span");
    name.className = "machines-vm-name";
    name.textContent = vm.name;
    const status = document.createElement("span");
    status.className = "machines-vm-status";
    status.textContent = runningIds.has(vm.id) ? "Running" : "Powered Off";
    li.append(icon, name, status);
    li.addEventListener("click", () => onSelect(vm.id));
    list.appendChild(li);
  }
  const statusbar = root.querySelector(".machines-status");
  statusbar.textContent = has ? `${vms.length} machine${vms.length === 1 ? "" : "s"}` : "No machines";
}
```
NOTE: confirm `paintGlyph`'s call signature against `js/icon-glyph.js` before relying on `{ cls }`; adapt to its actual API (it may take a class string or a spec object).

- [ ] **Step 6: Write `index.js`** — the factory + singleton manager window. Boot/gallery handlers are stubs here (filled in Tasks 6 + 7).

```js
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { confirmDialog } from "../../dialog.js";
import { listVms, deleteVm } from "./store.js";
import { renderLibrary } from "./manager.js";

export function create() {
  let root = null;
  let selectedId = null;
  const running = new Map(); // vmId -> { handle, win }  (populated in Task 7)

  function managerWin() { return getSingletonWindow("machines"); }
  function isVisible() {
    const w = managerWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function refresh() {
    if (!root) return;
    const vms = await listVms();
    if (selectedId && !vms.some((v) => v.id === selectedId)) selectedId = null;
    renderLibrary(root, { vms, runningIds: new Set(running.keys()), selectedId, onSelect: (id) => { selectedId = id; refresh(); } });
  }

  function openGallery() { console.log("[machines] gallery — Task 6"); }     // Task 6
  function bootVm(/* id */) { console.log("[machines] boot — Task 7"); }      // Task 7

  async function removeSelected() {
    if (!selectedId) return;
    const ok = await confirmDialog("Remove this virtual machine and its saved state?");
    if (!ok) return;
    await deleteVm(selectedId);
    selectedId = null;
    refresh();
  }

  async function ensureWindow() {
    return mountWindow({
      app: "machines",
      title: "Machines",
      singleton: true,
      minimized: true,
      width: 460,
      height: 360,
      minWidth: 320,
      minHeight: 220,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-manager"),
      setup(w, r) {
        root = r;
        r.querySelector(".machines-toolbar").addEventListener("click", (e) => {
          const b = e.target.closest("button[data-act]");
          if (!b) return;
          const act = b.dataset.act;
          if (act === "new") openGallery();
          else if (act === "start") bootVm(selectedId);
          else if (act === "poweroff") console.log("[machines] poweroff — Task 7");
          else if (act === "remove") removeSelected();
        });
        refresh();
      },
    });
  }

  async function show() {
    const w = await ensureWindow();
    showWindowGroup(w);
  }
  function hide() {
    const w = managerWin();
    if (w) hideWindowGroup(w);
  }
  async function onQuit() {
    for (const { handle } of running.values()) { try { await handle.destroy(); } catch {} }
    running.clear();
  }

  return { show, hide, isVisible, onQuit };
}
```

- [ ] **Step 7: Verify the shell renders headless.** Start the dev server (`python3 dev-server.py 8011 &`) and drive Chromium:
```bash
node -e '
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const p = await b.newPage();
  await p.goto("http://localhost:8011/?user=Tester");
  await p.waitForTimeout(1500);
  await p.evaluate(async () => { const r = await import("/js/app-registry.js"); await r.openApp("machines"); });
  await p.waitForTimeout(800);
  const empty = await p.locator(`yore-window[app="machines"] .machines-empty`).textContent();
  console.log("EMPTY:", empty);
  await p.screenshot({ path: "/tmp/machines-empty.png" });
  await b.close();
})();'
```
Expected: `EMPTY: No virtual machines yet — click New.` and a screenshot showing the toolbar + empty state.

- [ ] **Step 8: Run all CI gates, then commit.**
```bash
bun run lint && bun run format:check && bun run typecheck && bun test
git add js/apps/machines/manifest.js js/apps/machines/template.html js/apps/machines/style.css js/apps/machines/manager.js js/apps/machines/index.js js/app-registry.js
git commit -m "feat(machines): manifest, registry wiring, manager window shell
<trailers>"
```

---

## Task 6: Gallery (New → grid → create VM)

**Files:**
- Modify: `js/apps/machines/index.js` (replace the `openGallery` stub)
- Modify: `js/apps/machines/manager.js` (add `renderGallery`)

**Interfaces:**
- Consumes: `GALLERY_BACKEND_IDS` + `getBackend` (Task 3), `createVm` (Task 2).
- Produces: `manager.js` `renderGallery(root, { entries, onPick, onBack })` where `entries = [{ backendId, profile }]`; `showGallery(root, show: boolean)` toggling list vs gallery panes.

- [ ] **Step 1: Add `renderGallery` + pane toggle to `manager.js`.**

```js
export function showGallery(root, show) {
  root.querySelector(".machines-gallery").hidden = !show;
  root.querySelector(".machines-list").hidden = show || !root.querySelector(".machines-list li");
  root.querySelector(".machines-empty").hidden = show || !!root.querySelector(".machines-list li");
}

export function renderGallery(root, { entries, onPick }) {
  const grid = root.querySelector(".machines-gallery");
  grid.innerHTML = "";
  for (const { backendId, profile } of entries) {
    const tile = document.createElement("button");
    tile.className = "machines-tile";
    tile.type = "button";
    const icon = document.createElement("span");
    icon.className = `px-icon ${profile.icon}`;
    const name = document.createElement("span");
    name.textContent = profile.name;
    const desc = document.createElement("span");
    desc.className = "machines-vm-status";
    desc.textContent = profile.description;
    tile.append(icon, name, desc);
    tile.addEventListener("click", () => onPick(backendId, profile));
    grid.appendChild(tile);
  }
}
```

- [ ] **Step 2: Replace the `openGallery` stub in `index.js`** and import the new helpers.

```js
// add to the import from "./manager.js":
import { renderLibrary, renderGallery, showGallery } from "./manager.js";
// add to the imports:
import { GALLERY_BACKEND_IDS, getBackend } from "./backends/registry.js";
import { createVm } from "./store.js";
```
```js
  async function openGallery() {
    const entries = [];
    for (const id of GALLERY_BACKEND_IDS) {
      const backend = await getBackend(id);
      for (const profile of backend.catalog()) entries.push({ backendId: id, profile });
    }
    renderGallery(root, {
      entries,
      onPick: async (backendId, profile) => {
        await createVm({ name: profile.name, backendId, profileId: profile.id });
        showGallery(root, false);
        await refresh();
      },
    });
    showGallery(root, true);
  }
```

- [ ] **Step 3: Verify add-VM works headless** (Chromium driver). After opening the app, click New, click the first tile, confirm a library row appears:
```bash
node -e '
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const p = await b.newPage();
  await p.goto("http://localhost:8011/?user=Tester");
  await p.evaluate(async () => { const r = await import("/js/app-registry.js"); await r.openApp("machines"); });
  await p.waitForTimeout(800);
  const w = `yore-window[app="machines"]`;
  await p.locator(`${w} button[data-act="new"]`).click();
  await p.waitForTimeout(400);
  await p.locator(`${w} .machines-tile`).first().click();
  await p.waitForTimeout(400);
  console.log("ROWS:", await p.locator(`${w} .machines-list li`).count());
  await p.screenshot({ path: "/tmp/machines-added.png" });
  await b.close();
})();'
```
Expected: `ROWS: 1` (or more). Delete the VM after if re-running (IndexedDB persists across reloads).

- [ ] **Step 4: CI gates + commit.**
```bash
bun run lint && bun run format:check && bun run typecheck && bun test
git add js/apps/machines/index.js js/apps/machines/manager.js
git commit -m "feat(machines): OS gallery — New opens a grid, picking creates a VM
<trailers>"
```

---

## Task 7: Per-VM window — boot / pause / reset / power-off

**Files:**
- Create: `js/apps/machines/vm-window.js`
- Modify: `js/apps/machines/index.js` (replace `bootVm` + poweroff stubs, wire running map)

**Interfaces:**
- Consumes: `getBackend` (Task 3), `loadSnapshot`/`saveSnapshot`/`markBooted` (Task 2), `appWindows`/window helpers.
- Produces: `vm-window.js` `openVmWindow({ vm, profile, backend, savedState, onClosed }) → Promise<{ win, handle }>` — mounts the per-VM `instanceKey` window, boots the backend into `.vm-screen-host`, wires the VM toolbar, and snapshots+destroys on window close.

- [ ] **Step 1: Write `vm-window.js`.**

```js
// vm-window.js — one display window per running VM (instanceKey = vm.id).
// Mounts the backend's screen into the body, drives it from the toolbar,
// and on close snapshots state + powers the VM off.
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup } from "../../window-actions.js";

export async function openVmWindow({ vm, profile, backend, savedState, onClosed }) {
  let handle = null;
  let paused = false;

  const win = await mountWindow({
    app: "machines",
    instanceKey: vm.id,
    title: "machines:" + vm.id,
    label: vm.name,
    minimized: true,
    width: 660,
    height: 460,
    minWidth: 360,
    minHeight: 280,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-vm"),
    async setup(w, root) {
      const host = root.querySelector(".vm-screen-host");
      root.querySelector(".vm-status").textContent = `${vm.name} — booting…`;
      handle = await backend.boot(host, profile, savedState);
      root.querySelector(".vm-status").textContent = `${vm.name} — running`;
      w._vmHandle = handle;

      root.querySelector(".vm-toolbar").addEventListener("click", (e) => {
        const b = e.target.closest("button[data-act]");
        if (!b || !handle) return;
        if (b.dataset.act === "pause") {
          paused = !paused;
          if (paused) handle.pause();
          else handle.resume();
          root.querySelector(".vm-status").textContent = `${vm.name} — ${paused ? "paused" : "running"}`;
        } else if (b.dataset.act === "reset") {
          handle.reset();
        } else if (b.dataset.act === "poweroff") {
          import("../../window-actions.js").then((m) => m.closeWindow(w));
        }
      });
    },
  });

  // Snapshot + destroy when the window closes (power off).
  win.addEventListener("yore-window-closed", async () => {
    try {
      if (handle) {
        const blob = await handle.saveState();
        await onClosed?.(blob);
        await handle.destroy();
      }
    } catch (err) {
      console.error("[machines] power-off failed", err);
    }
  });

  showWindowGroup(win);
  return { win, handle: () => handle };
}
```
NOTE: confirm the close event name against `js/components/yore-window.js` / `window-actions.js` (`TOPIC_BEFORE_CLOSE`). If there's no `yore-window-closed` DOM event, register teardown via the documented close hook (`TOPIC_BEFORE_CLOSE` on `js/bus.js`, or `win._modalTeardown`-style) instead — grep `window-actions.js` for the exact teardown seam before finalizing.

- [ ] **Step 2: Wire `bootVm` + poweroff into `index.js`.** Replace the stubs:

```js
// add imports:
import { openVmWindow } from "./vm-window.js";
import { loadSnapshot, saveSnapshot, markBooted } from "./store.js";
import { closeWindow } from "../../window-actions.js";
```
```js
  async function bootVm(id) {
    if (!id || running.has(id)) return;
    const vms = await listVms();
    const vm = vms.find((v) => v.id === id);
    if (!vm) return;
    const backend = await getBackend(vm.backendId);
    const profile = backend.catalog().find((p) => p.id === vm.profileId);
    if (!profile) return;
    const savedState = await loadSnapshot(id);
    const { win, handle } = await openVmWindow({
      vm, profile, backend, savedState,
      onClosed: async (blob) => { await saveSnapshot(id, blob); },
    });
    running.set(id, { win, handle });
    await markBooted(id, Date.now());
    win.addEventListener("yore-window-closed", () => { running.delete(id); refresh(); });
    refresh();
  }

  async function powerOffSelected() {
    const rec = selectedId && running.get(selectedId);
    if (rec) closeWindow(rec.win);
  }
```
And in the toolbar handler, change the `poweroff` branch to call `powerOffSelected()`.

- [ ] **Step 3: Verify boot with the mock backend headless.** Temporarily exercise the mock path by adding `"mock"` to a local copy of `GALLERY_BACKEND_IDS` is NOT needed — instead drive boot directly against an existing v86 VM only if Task 1's CORS probe passed. To stay network-free in the sandbox, verify via the mock backend by calling the registry directly:
```bash
node -e '
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const p = await b.newPage();
  await p.goto("http://localhost:8011/?user=Tester");
  await p.evaluate(async () => {
    const reg = await import("/js/apps/machines/backends/registry.js");
    const { openVmWindow } = await import("/js/apps/machines/vm-window.js");
    const backend = await reg.getBackend("mock");
    const profile = backend.catalog()[0];
    await openVmWindow({ vm: { id: "test-mock", name: "Mock" }, profile, backend, onClosed: async () => {} });
  });
  await p.waitForTimeout(1000);
  console.log("CANVAS:", await p.locator(`yore-window[app="machines"][name] .machines-mock-canvas`).count());
  await p.screenshot({ path: "/tmp/machines-mock-vm.png" });
  await b.close();
})();'
```
Expected: `CANVAS: 1` and a screenshot showing the per-VM window with the "MOCK VM" canvas. (The selector `[name]` matches the per-VM window via its `name` attribute set from `label`.)

- [ ] **Step 4: CI gates + commit.**
```bash
bun run lint && bun run format:check && bun run typecheck && bun test
git add js/apps/machines/vm-window.js js/apps/machines/index.js
git commit -m "feat(machines): per-VM window — boot, pause, reset, power-off with snapshot
<trailers>"
```

---

## Task 8: Screenshots, real-v86 verification, and PR

**Files:**
- Create: `.screenshots/feat-machines-vm-app/*.webp` + matching `*.md` sidecars
- (No source changes unless verification surfaces a bug.)

- [ ] **Step 1: Capture the canonical screenshots** with the running dev server + Chromium: (a) empty manager, (b) the OS gallery, (c) a library with one VM, (d) a per-VM window (mock backend canvas). Save each as `.screenshots/feat-machines-vm-app/<name>.webp`.

- [ ] **Step 2: Write a mandatory sidecar `.md` for each** screenshot, using the CLAUDE.md template (`# title`, **Shows/Area/Used in/Captured**, then the relative `![](./<name>.webp)`).

- [ ] **Step 3: Surface the screenshots to Eric** via `SendUserFile`, and commit them on the branch:
```bash
git add .screenshots/feat-machines-vm-app
git commit -m "docs(machines): UI screenshots (manager, gallery, VM window)
<trailers>"
```

- [ ] **Step 4: Real-v86 verification (requires network — do on the PR preview deploy).** Open the PR preview URL, launch Machines, New → pick **FreeDOS**, confirm it boots to a `C:\>` prompt in its window; power it off and re-open to confirm the snapshot resumed. Record the result (pass/fail + screenshot) in a PR comment. (Boot needs the image fetch from `raw.githubusercontent.com/copy/images` to succeed under the live deploy's COEP isolation — the whole point of the Task-1 mirror choice.)

- [ ] **Step 5: Open the PR.** Push the branch and open a PR whose body embeds the screenshots inline via the `blob/<full-sha>/<path>?raw=true` form (per CLAUDE.md), references each sidecar as a provenance footnote, and explicitly calls out the **remote-fetch exception** (OS images from `raw.githubusercontent.com/copy/images`, modeled on WASM-4; copy.sh was rejected for lacking CORS) so reviewers see the deviation was deliberate and verified. End the PR body with the Generated-with trailer.

---

## Self-Review

**Spec coverage:**
- Manager + per-VM windows → Tasks 5, 7. ✅
- Backend interface (catalog/boot/VmHandle, `exclusive`) → Task 3 (+ v86 Task 4, mock Task 3). ✅
- Persistent library + snapshots (yore-machines IndexedDB) → Task 2; snapshot on close / restore on boot → Task 7. ✅
- Gallery (copy/images-mirrored profiles) → Tasks 1 (data) + 6 (UI). ✅
- Remote-fetch exception + WASM-4 precedent + COEP de-risk → Task 1 (probe), Task 4 (v86 fetch), Task 8 (PR callout + preview verify). ✅
- `mock` backend for sandbox testing/screenshots → Task 3, used in Tasks 7–8. ✅
- Registry wiring, manifest, no-emoji glyphs, UI primitives, factory/`onQuit` → Task 5. ✅
- bun-test leaf logic (catalog shape, name dedup, conformance) → Tasks 1, 2, 3. ✅
- Future Mac backends slot into the same interface → satisfied by the Task 3 interface; no v1 task (correct — out of scope). ✅

**Placeholder scan:** The only "fill the rest" is Task 1 Step 5's catalog, which the controller pre-resolved to four concrete profiles with confirmed mirror URLs — not a TODO. The `console.log` stubs in Task 5 are deliberately replaced in Tasks 6/7 (called out in the Interfaces blocks).

**Type consistency:** `VmHandle` = `{ pause, resume, reset, saveState, destroy }` consistent across `backend-types.js`, `mock.js`, `v86.js`, and `vm-window.js`. `Profile` = `{ id, name, description, icon, config }` consistent across types, catalog, gallery. Store fns (`listVms/createVm/deleteVm/loadSnapshot/saveSnapshot/markBooted`) match between `store.js` and `index.js`/`vm-window.js`. `GALLERY_BACKEND_IDS` named consistently in Tasks 3 and 6.

**Open verification seams flagged for the implementer** (don't guess — grep first): `paintGlyph` call signature (`js/icon-glyph.js`), the window-close teardown event/hook (`window-actions.js` / `yore-window.js`), and which `px-*` glyphs actually exist (`css/icons.css`).
