# Disc Package System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an app pull heavy content on demand as a CD-ROM disc image — fetched once from our CORP-enabled R2 host, persisted as a userFS file, and mounted read-only into the VFS — so the base app stays lean and the content works offline after install.

**Architecture:** A small package layer (`js/packages/`) exposes one seam, `ensureDisc(pkgId)`. It looks the package up in an in-repo registry, and if the `.iso` isn't already in `/Home/Library/Discs/` it runs a retro Setup wizard (fetch → verify sha256 → write → mount), otherwise it re-mounts instantly. Mounting, ISO parsing, userFS persistence, and the R2 Worker all reuse existing code; the only new runtime modules are the registry, the install orchestrator, a hash helper, and the wizard app.

**Tech Stack:** Vanilla ES modules (no build step), `bun test` for pure logic, Playwright for DOM/VFS/visual, Cloudflare Worker + R2 for hosting, existing ISO 9660 parser/builder (`js/vfs/iso9660.js`, `iso-builder.js`).

## Global Constraints

- **No remote dependencies / no CDN.** Everything third-party is vendored; install source must be same-origin or our CORP-stamped Worker. Page runs under COOP `same-origin` + COEP `require-corp`.
- **Relative asset/import paths only** (previews serve from a subpath).
- **Shadow-DOM isolation is mandatory** for app windows: mount via `mountWindow({ styles:[sheet], setup(win, root){…} })`; query body through the content `root`, never `win.querySelector`. `style.css` uses bare selectors; `:host([mobile])` for mobile.
- **UI primitives, never browser-native:** dialogs via `js/dialog.js`, menus via `js/menu.js`, tray via `js/taskbar/tray.js`. Native `<progress>` (styled in `css/base.css`) IS allowed.
- **Icons are SVG only** (`px-*` classes from `css/icons.css`), never text/emoji. `cursor: var(--cursor-*)`, never bare keywords. Colors from `css/tokens.css`, never hand-rolled palettes.
- **Use `bunx`, not `npx`.** Four CI gates must pass before pushing: `bun run lint && bun run format:check && bun run typecheck && bun test`. `bun run format` / `bun run lint:fix` auto-fix.
- **Stage files explicitly by path.** Never `git add -A` / `git commit -a`.
- **Network identifiers use "cb", not "codebutler".**
- **No cross-app imports.** Shared code lives under `js/<name>/`; cross-app launch goes through `loadAppModule("<id>")`.

---

### Task 1: Package registry

The in-repo catalog of installable discs. Pure data + a lookup helper. Type-checked under `checkJs`.

**Files:**
- Create: `js/packages/registry.js`
- Test: `js/packages/registry.test.js`

**Interfaces:**
- Produces: `getPackage(pkgId) → PackageEntry` (throws if unknown); `listPackages() → PackageEntry[]`. `PackageEntry = { pkgId, title, isoName, url, bytes, sha256, version, volumeName }`.

- [ ] **Step 1: Write the failing test**

```js
// js/packages/registry.test.js
import { test, expect } from "bun:test";
import { getPackage, listPackages } from "./registry.js";

test("getPackage returns the sample entry with all required fields", () => {
  const e = getPackage("sample");
  expect(e.pkgId).toBe("sample");
  for (const k of ["title", "isoName", "url", "bytes", "sha256", "version", "volumeName"]) {
    expect(e[k] !== undefined && e[k] !== null && e[k] !== "").toBe(true);
  }
  expect(e.isoName).toMatch(/\.iso$/);
});

test("getPackage throws on unknown id", () => {
  expect(() => getPackage("nope")).toThrow();
});

test("all package ids are unique", () => {
  const ids = listPackages().map((p) => p.pkgId);
  expect(new Set(ids).size).toBe(ids.length);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test js/packages/registry.test.js`
Expected: FAIL — cannot find module `./registry.js`.

- [ ] **Step 3: Write the registry**

```js
// js/packages/registry.js
// In-repo catalog of installable disc packages (issue #288). Each entry
// is the static truth about one package; ensureDisc(pkgId) consumes it.
// Republishing a rebuilt .iso means bumping `version` + `sha256` here and
// uploading the new object to R2 (see scripts/build-sample-iso-package.mjs).
//
// `url` points at the CORP-stamped preview Worker's packages/ route:
//   https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso
// The sha256 is verified over the downloaded bytes before anything is
// persisted or mounted.

/**
 * @typedef {Object} PackageEntry
 * @property {string} pkgId      Stable id apps reference.
 * @property {string} title      Human label shown in the Setup wizard.
 * @property {string} isoName    Filename under /Home/Library/Discs/.
 * @property {string} url        CORP-stamped absolute URL to the .iso.
 * @property {number} bytes      Expected size (drives the progress bar).
 * @property {string} sha256     Lowercase hex digest of the .iso bytes.
 * @property {number} version    Bumped on every rebuild; staleness check.
 * @property {string} volumeName Mounted disc name under /Discs/.
 */

/** @type {Record<string, PackageEntry>} */
const PACKAGES = {
  sample: {
    pkgId: "sample",
    title: "Sample Disc",
    isoName: "sample.iso",
    url: "https://pc-previews.eric-c6b.workers.dev/packages/sample/1.iso",
    bytes: 0, // filled in by build script output (Task 10)
    sha256: "", // filled in by build script output (Task 10)
    version: 1,
    volumeName: "Sample Disc",
  },
};

/** @param {string} pkgId */
export function getPackage(pkgId) {
  const entry = PACKAGES[pkgId];
  if (!entry) throw new Error(`Unknown package: ${pkgId}`);
  return entry;
}

export function listPackages() {
  return Object.values(PACKAGES);
}
```

Note: the test asserts `sha256`/`bytes` are non-empty, but Task 10 fills them. For now set `sha256: "0".repeat(64)` and `bytes: 1` so Task 1 passes in isolation; Task 10 replaces both with the real build output and re-runs this test.

- [ ] **Step 4: Adjust placeholder values so the test passes**

In `js/packages/registry.js`, set `bytes: 1` and `sha256: "0000000000000000000000000000000000000000000000000000000000000000"`.

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test js/packages/registry.test.js`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add js/packages/registry.js js/packages/registry.test.js
git commit -m "feat(packages): in-repo disc package registry (#288)"
```

---

### Task 2: Hash verification helper

Pure sha256 helper used to verify downloaded bytes before persisting.

**Files:**
- Create: `js/packages/verify.js`
- Test: `js/packages/verify.test.js`

**Interfaces:**
- Produces: `sha256Hex(bytes) → Promise<string>` (lowercase hex), `verifyBytes(bytes, expectedHex) → Promise<boolean>`. `bytes` is a `Uint8Array` or `ArrayBuffer`.

- [ ] **Step 1: Write the failing test**

```js
// js/packages/verify.test.js
import { test, expect } from "bun:test";
import { sha256Hex, verifyBytes } from "./verify.js";

// echo -n "abc" | sha256sum
const ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

test("sha256Hex of 'abc' matches the known vector", async () => {
  expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(ABC);
});

test("verifyBytes is case-insensitive on the expected digest", async () => {
  const b = new TextEncoder().encode("abc");
  expect(await verifyBytes(b, ABC.toUpperCase())).toBe(true);
});

test("verifyBytes rejects a wrong digest", async () => {
  expect(await verifyBytes(new TextEncoder().encode("abc"), "deadbeef")).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test js/packages/verify.test.js`
Expected: FAIL — cannot find module `./verify.js`.

- [ ] **Step 3: Write the helper**

```js
// js/packages/verify.js
// Pure sha256 verification for downloaded package bytes. Uses Web Crypto
// (available in the browser and under bun), so this module imports cleanly
// headless.

/** @param {Uint8Array|ArrayBuffer} bytes */
export async function sha256Hex(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {Uint8Array|ArrayBuffer} bytes
 * @param {string} expectedHex
 */
export async function verifyBytes(bytes, expectedHex) {
  return (await sha256Hex(bytes)) === String(expectedHex).toLowerCase();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test js/packages/verify.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add js/packages/verify.js js/packages/verify.test.js
git commit -m "feat(packages): sha256 verification helper (#288)"
```

---

### Task 3: Streaming download helper

Reads a fetch response body as a stream, accumulating bytes and reporting progress. Lives in `install.js` but is tested in isolation.

**Files:**
- Create: `js/packages/install.js`
- Test: `js/packages/install.test.js`

**Interfaces:**
- Produces: `downloadStream(fetchImpl, url, { signal, onProgress }) → Promise<Uint8Array>`. `onProgress(loadedBytes, totalBytes)` is called per chunk; `totalBytes` is `0` when no `Content-Length`. Throws `Error("HTTP <status>")` on non-2xx. Propagates the fetch's `AbortError`.
- Produces: `class CancelError extends Error` (used by Task 4; defined here so install.js owns it).

- [ ] **Step 1: Write the failing test**

```js
// js/packages/install.test.js
import { test, expect } from "bun:test";
import { downloadStream, CancelError } from "./install.js";

function fakeResponse(chunks, { ok = true, status = 200, total } = {}) {
  const stream = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  const headers = new Map();
  if (total != null) headers.set("content-length", String(total));
  return { ok, status, body: stream, headers: { get: (k) => headers.get(k) ?? null } };
}

test("downloadStream concatenates chunks and reports progress", async () => {
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const progress = [];
  const fetchImpl = async () => fakeResponse(chunks, { total: 5 });
  const out = await downloadStream(fetchImpl, "x", { onProgress: (l, t) => progress.push([l, t]) });
  expect([...out]).toEqual([1, 2, 3, 4, 5]);
  expect(progress).toEqual([[3, 5], [5, 5]]);
});

test("downloadStream throws on a non-ok response", async () => {
  const fetchImpl = async () => fakeResponse([], { ok: false, status: 404 });
  await expect(downloadStream(fetchImpl, "x")).rejects.toThrow("HTTP 404");
});

test("CancelError is an Error subclass", () => {
  expect(new CancelError("sample")).toBeInstanceOf(Error);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test js/packages/install.test.js`
Expected: FAIL — cannot find module `./install.js`.

- [ ] **Step 3: Write `downloadStream` + `CancelError`**

```js
// js/packages/install.js
// Disc package installer. ensureDisc(pkgId) is the only seam apps call:
// it resolves the registry entry, and if the .iso isn't already in
// /Home/Library/Discs/ it runs the Setup wizard (fetch → verify → write →
// mount), otherwise it re-mounts instantly. The pure orchestration lives
// in installCore() with injected deps so it unit-tests headless; ensureDisc
// wires the real VFS / iso-mount / installer-app deps via dynamic import.

export class CancelError extends Error {
  /** @param {string} pkgId */
  constructor(pkgId) {
    super(`Install cancelled: ${pkgId}`);
    this.name = "CancelError";
    this.pkgId = pkgId;
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{ signal?: AbortSignal, onProgress?: (loaded:number, total:number)=>void }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function downloadStream(fetchImpl, url, { signal, onProgress } = {}) {
  const resp = await fetchImpl(url, { signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test js/packages/install.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add js/packages/install.js js/packages/install.test.js
git commit -m "feat(packages): streaming download helper + CancelError (#288)"
```

---

### Task 4: Install state machine (`installCore`)

The pure orchestrator: decide whether to mount-from-cache, prompt-for-update, or fetch-verify-write-mount, with retry/cancel. All side effects are injected.

**Files:**
- Modify: `js/packages/install.js`
- Test: `js/packages/install.test.js`

**Interfaces:**
- Consumes: `downloadStream` (Task 3), `CancelError` (Task 3).
- Produces: `installCore(entry, deps) → Promise<string>` returning the mounted `/Discs/<volume>` path. `entry` is a `PackageEntry`. `deps = { stat, mkdirp, write, mountIso, verify, ui, fetchImpl }`.
  - `stat(path) → Promise<record|null>` — userFS record carries `pkgVersion` from the prior install.
  - `mkdirp(path) → Promise<void>` — recursive mkdir.
  - `write(path, record) → Promise<record>` — returns the written record (has `id`, `path`).
  - `mountIso(record, { base }) → Promise<string>` — returns the mount path.
  - `verify(bytes, sha256) → Promise<boolean>`.
  - `ui` — the wizard view (Task 7): `begin({title, totalBytes}) → { signal: AbortSignal }`, `progress(loaded)`, `fail(message) → Promise<'retry'|'cancel'>`, `confirmUpdate({title, totalBytes}) → Promise<'update'|'keep'>`, `finish() → Promise<void>`.
  - `fetchImpl` — defaults to global `fetch`.

- [ ] **Step 1: Write the failing tests**

```js
// append to js/packages/install.test.js
import { installCore } from "./install.js";

const ENTRY = {
  pkgId: "sample", title: "Sample Disc", isoName: "sample.iso",
  url: "/fixture.iso", bytes: 3, sha256: "good", version: 2, volumeName: "Sample Disc",
};

function bytesResponse(arr) {
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(arr)); c.close(); } });
  return { ok: true, status: 200, body: stream, headers: { get: () => String(arr.length) } };
}

function fakeUi() {
  return {
    events: [],
    begin(o) { this.events.push(["begin", o.title]); return { signal: new AbortController().signal }; },
    progress(l) { this.events.push(["progress", l]); },
    async fail(m) { this.events.push(["fail", m]); return "cancel"; },
    async confirmUpdate() { this.events.push(["confirmUpdate"]); return "update"; },
    async finish() { this.events.push(["finish"]); },
  };
}

function baseDeps(over = {}) {
  return {
    stat: async () => null,
    mkdirp: async () => {},
    write: async (path, rec) => ({ ...rec, id: "id1", path }),
    mountIso: async (rec, { base }) => `${base}/${ENTRY.volumeName}`,
    verify: async () => true,
    fetchImpl: async () => bytesResponse([1, 2, 3]),
    ui: fakeUi(),
    ...over,
  };
}

test("fresh install: fetch → verify → write → mount", async () => {
  const deps = baseDeps();
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(deps.ui.events.map((e) => e[0])).toEqual(["begin", "progress", "finish"]);
});

test("already installed, same version: mounts without fetching", async () => {
  let fetched = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 2 }),
    fetchImpl: async () => { fetched = true; return bytesResponse([1, 2, 3]); },
  });
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(fetched).toBe(false);
  expect(deps.ui.events).toEqual([]);
});

test("stale version, user keeps current: mounts existing without fetching", async () => {
  let fetched = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 1 }),
    fetchImpl: async () => { fetched = true; return bytesResponse([1, 2, 3]); },
    ui: { ...fakeUi(), async confirmUpdate() { return "keep"; } },
  });
  expect(await installCore(ENTRY, deps)).toBe("/Discs/Sample Disc");
  expect(fetched).toBe(false);
});

test("checksum mismatch then cancel: rejects with CancelError, nothing written", async () => {
  let wrote = false;
  const deps = baseDeps({
    verify: async () => false,
    write: async (p, r) => { wrote = true; return { ...r, id: "x", path: p }; },
  });
  await expect(installCore(ENTRY, deps)).rejects.toBeInstanceOf(CancelError);
  expect(wrote).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test js/packages/install.test.js`
Expected: FAIL — `installCore` is not exported.

- [ ] **Step 3: Implement `installCore`**

Append to `js/packages/install.js`:

```js
const DISCS_DIR = "/Home/Library/Discs";

/**
 * @param {import('./registry.js').PackageEntry} entry
 * @param {{
 *   stat: (p:string)=>Promise<any>,
 *   mkdirp: (p:string)=>Promise<void>,
 *   write: (p:string, rec:any)=>Promise<any>,
 *   mountIso: (rec:any, opts:{base:string})=>Promise<string>,
 *   verify: (bytes:Uint8Array, sha:string)=>Promise<boolean>,
 *   ui: any,
 *   fetchImpl?: typeof fetch,
 * }} deps
 * @returns {Promise<string>}
 */
export async function installCore(entry, deps) {
  const { stat, mkdirp, write, mountIso, verify, ui, fetchImpl = fetch } = deps;
  const isoPath = `${DISCS_DIR}/${entry.isoName}`;

  const existing = await stat(isoPath);
  if (existing) {
    if (existing.pkgVersion === entry.version) {
      return mountIso(existing, { base: "/Discs" });
    }
    const choice = await ui.confirmUpdate({ title: entry.title, totalBytes: entry.bytes });
    if (choice === "keep") return mountIso(existing, { base: "/Discs" });
    // else: fall through and (re)download, overwriting the stale file.
  }

  for (;;) {
    const { signal } = ui.begin({ title: entry.title, totalBytes: entry.bytes });
    try {
      const bytes = await downloadStream(fetchImpl, entry.url, {
        signal,
        onProgress: (loaded) => ui.progress(loaded),
      });
      if (!(await verify(bytes, entry.sha256))) throw new Error("Checksum mismatch");
      await mkdirp(DISCS_DIR);
      const rec = await write(isoPath, {
        type: "file",
        blob: new Blob([bytes], { type: "application/x-iso9660-image" }),
        mime: "application/x-iso9660-image",
        size: bytes.length,
        kind: "disc",
        origName: entry.isoName,
        icon: "px-cd",
        pkgVersion: entry.version,
        versioning: false,
      });
      await ui.finish();
      return mountIso(rec, { base: "/Discs" });
    } catch (err) {
      if (err && err.name === "AbortError") throw new CancelError(entry.pkgId);
      const action = await ui.fail(String((err && err.message) || err));
      if (action === "cancel") throw new CancelError(entry.pkgId);
      // action === "retry": loop again.
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test js/packages/install.test.js`
Expected: PASS (all install tests).

- [ ] **Step 5: Commit**

```bash
git add js/packages/install.js js/packages/install.test.js
git commit -m "feat(packages): install state machine with retry/cancel/update (#288)"
```

---

### Task 5: `mountIso` base-path option

Let package installs mount at `/Discs/<vol>` while user-double-clicked ISOs keep mounting at the computer root.

**Files:**
- Modify: `js/vfs/iso-mount.js`

**Interfaces:**
- Produces: `mountIso(entry, { base = "" } = {}) → Promise<string>` — mounts at `<base>/<Volume Name>`; default `""` preserves today's root behavior. `ejectIso`, `isMountedVolume` unchanged.

- [ ] **Step 1: Add the `base` option to `freeMountPath` and `mountIso`**

In `js/vfs/iso-mount.js`, change `freeMountPath` to accept a base:

```js
async function freeMountPath(name, base = "") {
  let candidate = base + "/" + name;
  for (let n = 2; await stat(candidate); n++) candidate = base + "/" + name + " " + n;
  return candidate;
}
```

Change `mountIso`'s signature and the `freeMountPath` call:

```js
export async function mountIso(entry, { base = "" } = {}) {
  for (const [path, info] of active) {
    if (entry.id && info.sourceId === entry.id) return path;
  }
  const blob = await readBlob(entry.path);
  const parsed = await parseIso(blob);
  const name = volumeName(parsed.volumeLabel, entry);
  const path = await freeMountPath(name, base);
  const fs = createIsoFs({
    blob,
    parsed,
    key: String(++counter),
    rootName: path.slice(1),
  });
  mount(path, fs, { xattrs: { "/": { icon: "px-cd" } } });
  active.set(path, { sourceId: entry.id || null });
  return path;
}
```

Note: `rootName: path.slice(1)` becomes e.g. `Discs/Sample Disc`. Verify in the Task 11 E2E that disc contents read correctly through the mount; if the iso-fs `rootName` must be a single segment, set `rootName: name` instead. (This is exercised by the E2E read assertion.)

- [ ] **Step 2: Update the module header comment**

Change the top comment's first sentence to note the optional base:

```js
// ISO mounting service — glues an .iso file in the VFS to a mounted
// removable volume at <base>/<Volume Name> (base defaults to "" → the
// computer root, Mac-style; package installs pass base="/Discs").
```

- [ ] **Step 3: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: no new errors in `js/vfs/iso-mount.js`. (Existing callers in `js/file-opener.js` still pass one arg — the option is optional, so they're unaffected.)

- [ ] **Step 4: Commit**

```bash
git add js/vfs/iso-mount.js
git commit -m "feat(vfs): optional base mount path for mountIso (#288)"
```

---

### Task 6: VFS carve-out so discs are deletable in Filer (= uninstall)

`/Home/Library` is shell-read-only. Uninstall = deleting the `.iso` in Filer, so `/Home/Library/Discs` must be a writable exception (precedent: `Startup`, `Scripts`).

**Files:**
- Modify: `js/vfs/index.js:469`

**Interfaces:**
- Produces: `isUserReadOnly("/Home/Library/Discs/<x>.iso") === false` (Filer/Desktop allow delete), while raw VFS writes to `/Home/Library/Discs` already work.

- [ ] **Step 1: Add the carve-out**

In `js/vfs/index.js`, change the `USER_WRITABLE_EXCEPTIONS` array (currently line ~469):

```js
const USER_WRITABLE_EXCEPTIONS = [
  "/Home/Library/Startup",
  "/Home/Library/Scripts",
  "/Home/Library/Discs",
];
```

- [ ] **Step 2: Update the comment above it**

Extend the existing comment block to mention Discs:

```js
// /Home/Library/Discs holds installed disc-package .iso files (issue
// #288); the user deletes one in Filer to uninstall that package, so it
// must be user-writable through the shell even though Library otherwise
// isn't.
```

- [ ] **Step 3: Typecheck + lint**

Run: `bunx tsc -p jsconfig.json && bun run lint`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add js/vfs/index.js
git commit -m "feat(vfs): make /Home/Library/Discs user-writable for uninstall (#288)"
```

---

### Task 7: Setup wizard app

A retro InstallShield/dial-up-style progress window. Passive view; `install.js` drives it. Exposes the `ui` object `installCore` consumes, via an `installerUI()` intent method on the app instance.

**Files:**
- Create: `js/apps/installer/manifest.js`
- Create: `js/apps/installer/index.js`
- Create: `js/apps/installer/template.html`
- Create: `js/apps/installer/style.css`
- Modify: `js/app-registry.js` (register the manifest)

**Interfaces:**
- Consumes: `mountWindow`, `getSingletonWindow` (`js/app-mount.js`), `loadTemplate` (`js/template-loader.js`), `importCss` (`js/css-import.js`), `showWindowGroup`/`hideWindowGroup` (`js/window-actions.js`).
- Produces: app instance `{ show, hide, isVisible, installerUI }`. `installerUI()` returns `{ begin({title,totalBytes})→{signal}, progress(loaded), fail(message)→Promise<'retry'|'cancel'>, confirmUpdate({title,totalBytes})→Promise<'update'|'keep'>, finish()→Promise<void> }`.

- [ ] **Step 1: Write the manifest**

```js
// js/apps/installer/manifest.js
export const manifest = {
  label: "Setup",
  kind: "app",
  category: "tool",
  icon: "px-cd",
  description: "Installs disc packages on demand.",
  keywords: ["setup", "install", "installer", "disc", "package"],
  hidden: true, // driven by ensureDisc, not launched from the Start menu
  module: () => import("./index.js"),
};
```

Note: confirm `hidden` is the field the Start menu honors — grep `js/taskbar/start-menu.js` for the property it filters on (e.g. `hidden`/`noMenu`). Use whatever that file checks; if none exists, drop the field (a Setup entry in the menu is harmless).

- [ ] **Step 2: Write the template**

```html
<!-- js/apps/installer/template.html -->
<template id="tpl-installer">
  <div class="setup">
    <div class="setup-banner">
      <span class="px-icon px-cd setup-banner-icon"></span>
      <div class="setup-headline">
        <div class="setup-title">Setup</div>
        <div class="setup-message">Preparing…</div>
      </div>
    </div>
    <div class="setup-body">
      <progress class="setup-progress" max="100" value="0"></progress>
      <div class="setup-stats"><span class="setup-pct">0%</span></div>
    </div>
    <div class="setup-buttons">
      <button class="setup-update" hidden>Update</button>
      <button class="setup-keep" hidden>Keep Current</button>
      <button class="setup-retry" hidden>Retry</button>
      <button class="setup-cancel">Cancel</button>
    </div>
  </div>
</template>
```

- [ ] **Step 3: Write the style**

```css
/* js/apps/installer/style.css — bare selectors; the window's shadow IS the scope. */
.setup { display: flex; flex-direction: column; gap: 12px; padding: 14px; min-width: 360px; }
.setup-banner { display: flex; gap: 12px; align-items: center; }
.setup-banner-icon { width: 32px; height: 32px; }
.setup-title { font-size: 1.1em; }
.setup-message { color: rgb(var(--c-fg) / 0.7); }
.setup-progress { width: 100%; }
.setup-stats { font-variant-numeric: tabular-nums; color: rgb(var(--c-fg) / 0.7); }
.setup-buttons { display: flex; gap: 8px; justify-content: flex-end; }
.setup-buttons button { cursor: var(--cursor-pointer); }
.setup.is-error .setup-message { color: rgb(var(--c-accent) / 1); }
```

- [ ] **Step 4: Write the app**

```js
// js/apps/installer/index.js
// Setup wizard — a passive progress view driven by js/packages/install.js.
// ensureDisc() loads this app via the registry and calls installerUI() to
// get the controller object (begin/progress/fail/confirmUpdate/finish).
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";

export function create() {
  let bodyRoot = null;

  function win() {
    return getSingletonWindow("installer");
  }

  async function ensureWindow() {
    const w = await mountWindow({
      app: "installer",
      title: "Setup",
      singleton: true,
      noResize: true,
      noMaximize: true,
      width: 420,
      height: 220,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/installer/template.html", "tpl-installer"),
      setup: (_w, root) => {
        bodyRoot = root;
      },
    });
    showWindowGroup(w);
    return w;
  }

  const $ = (sel) => bodyRoot?.querySelector(sel);

  function setButtons({ update, keep, retry, cancel }) {
    $(".setup-update").hidden = !update;
    $(".setup-keep").hidden = !keep;
    $(".setup-retry").hidden = !retry;
    $(".setup-cancel").hidden = !cancel;
  }

  function onClick(sel, fn) {
    const el = $(sel);
    el.onclick = fn;
  }

  function installerUI() {
    return {
      async begin({ title, totalBytes }) {
        await ensureWindow();
        $(".setup").classList.remove("is-error");
        $(".setup-message").textContent = `Installing ${title}…`;
        const prog = $(".setup-progress");
        prog.removeAttribute("value"); // indeterminate until first chunk if no length
        if (totalBytes) prog.value = 0;
        $(".setup-pct").textContent = totalBytes ? "0%" : "";
        const controller = new AbortController();
        setButtons({ cancel: true });
        onClick(".setup-cancel", () => controller.abort());
        this._total = totalBytes;
        return { signal: controller.signal };
      },
      progress(loaded) {
        const prog = $(".setup-progress");
        if (this._total) {
          const pct = Math.min(100, Math.round((loaded / this._total) * 100));
          prog.value = pct;
          $(".setup-pct").textContent = `${pct}%`;
        }
      },
      async fail(message) {
        await ensureWindow();
        $(".setup").classList.add("is-error");
        $(".setup-message").textContent = `Couldn't install: ${message}`;
        setButtons({ retry: true, cancel: true });
        return new Promise((resolve) => {
          onClick(".setup-retry", () => resolve("retry"));
          onClick(".setup-cancel", () => resolve("cancel"));
        });
      },
      async confirmUpdate({ title, totalBytes }) {
        await ensureWindow();
        $(".setup").classList.remove("is-error");
        const mb = totalBytes ? ` (${Math.round(totalBytes / 1e6)} MB)` : "";
        $(".setup-message").textContent = `A newer version of ${title} is available${mb}.`;
        $(".setup-progress").value = 0;
        $(".setup-pct").textContent = "";
        setButtons({ update: true, keep: true });
        return new Promise((resolve) => {
          onClick(".setup-update", () => resolve("update"));
          onClick(".setup-keep", () => resolve("keep"));
        });
      },
      async finish() {
        $(".setup-message").textContent = "Done.";
        $(".setup-progress").value = 100;
        $(".setup-pct").textContent = "100%";
        setButtons({});
        await new Promise((r) => setTimeout(r, 800));
        hide();
      },
    };
  }

  function show() {
    return ensureWindow();
  }
  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }
  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  return { show, hide, isVisible, installerUI };
}
```

- [ ] **Step 5: Register the manifest in `js/app-registry.js`**

Add an import next to the other manifest imports (near `calcManifest`):

```js
import { manifest as installerManifest } from "./apps/installer/manifest.js";
```

Add it to the `APPS` map (alphabetical-ish, near `calc`):

```js
  installer: installerManifest,
```

- [ ] **Step 6: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean (run `bun run format` first if format:check complains).

- [ ] **Step 7: Commit**

```bash
git add js/apps/installer/manifest.js js/apps/installer/index.js js/apps/installer/template.html js/apps/installer/style.css js/app-registry.js
git commit -m "feat(installer): retro Setup wizard app for disc installs (#288)"
```

---

### Task 8: `ensureDisc` — wire real deps

The public seam. Resolves the registry entry, builds real deps (VFS, iso-mount, verify, installer UI), and runs `installCore`.

**Files:**
- Modify: `js/packages/install.js`

**Interfaces:**
- Consumes: `getPackage` (Task 1), `verifyBytes` (Task 2), `installCore` (Task 4), `mountIso` (Task 5), installer `installerUI()` (Task 7), `vfs.stat/mkdir/write` (`js/vfs/index.js`), `loadAppModule` (`js/app-registry.js`).
- Produces: `ensureDisc(pkgId) → Promise<string>` — the mounted `/Discs/<vol>` path. Rejects with `CancelError` if the user cancels.

- [ ] **Step 1: Append `ensureDisc` (and a recursive mkdir helper) to `js/packages/install.js`**

```js
/** Recursive mkdir over the VFS, ignoring already-existing segments. */
async function makeMkdirp(vfs) {
  return async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) {
        await vfs.mkdir(cur, cur === dir ? { icon: "px-folder" } : undefined);
      }
    }
  };
}

/**
 * Ensure the disc for `pkgId` is installed and mounted; returns its
 * /Discs/<volume> path. Runs the Setup wizard only when a fetch is needed.
 * @param {string} pkgId
 * @returns {Promise<string>}
 */
export async function ensureDisc(pkgId) {
  const { getPackage } = await import("./registry.js");
  const { verifyBytes } = await import("./verify.js");
  const vfs = await import("../vfs/index.js");
  const { mountIso } = await import("../vfs/iso-mount.js");
  const { loadAppModule } = await import("../app-registry.js");

  const entry = getPackage(pkgId);
  const installer = await loadAppModule("installer");
  const ui = installer.installerUI();

  return installCore(entry, {
    stat: vfs.stat,
    mkdirp: await makeMkdirp(vfs),
    write: vfs.write,
    mountIso,
    verify: verifyBytes,
    ui,
  });
}
```

- [ ] **Step 2: Confirm the unit tests still pass (ensureDisc isn't unit-tested; installCore tests must be green)**

Run: `bun test js/packages/`
Expected: PASS — no regressions. (`ensureDisc`'s wiring is verified by the Task 11 E2E.)

- [ ] **Step 3: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add js/packages/install.js
git commit -m "feat(packages): ensureDisc seam wiring real VFS + wizard deps (#288)"
```

---

### Task 9: Worker `packages/` route

The preview Worker only serves `pr-<N>/` and `base/` layers today. Add a `packages/<id>/<version>.iso` route served straight from R2 with CORP + immutable cache.

**Files:**
- Modify: `infra/preview-worker/src/index.js`

**Interfaces:**
- Produces: `GET /packages/<id>/<version>.iso` → the R2 object at key `packages/<id>/<version>.iso`, with `Cross-Origin-Resource-Policy: cross-origin` and `Cache-Control: public, max-age=31536000, immutable`. 404 if absent.

- [ ] **Step 1: Add the packages branch**

In `infra/preview-worker/src/index.js`, inside `fetch`, immediately after the `segs`/`layer` are computed and **before** the `if (!/^pr-\d+$/.test(layer) && layer !== "base")` check, insert:

```js
    // Disc packages (issue #288): immutable, versioned .iso objects served
    // straight from R2 with CORP so apps can fetch them under require-corp.
    if (layer === "packages") {
      const key = `packages/${segs.slice(1).join("/")}`;
      const obj = await env.PREVIEWS.get(key);
      if (!obj) return withHeaders(`Not found: ${key}\n`, { status: 404 }, "x.txt");
      return withHeaders(obj.body, { status: 200 }, key, {
        "Cache-Control": "public, max-age=31536000, immutable",
        ETag: obj.httpEtag,
      });
    }
```

Add `iso` to the `TYPES` table so the content-type is sensible:

```js
  iso: "application/x-iso9660-image",
```

- [ ] **Step 2: Lint + format the worker source**

Run: `bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 3: Manual verification note (no automated harness for the Worker)**

The Worker has no in-repo test harness and needs the R2 binding, so this route is verified manually after deploy:

```bash
# After the .iso is uploaded (Task 10) and the worker deployed:
curl -sI https://pc-previews.eric-c6b.workers.dev/packages/sample/1.iso \
  | grep -i 'cross-origin-resource-policy\|content-type\|cache-control'
# Expect: cross-origin-resource-policy: cross-origin
#         content-type: application/x-iso9660-image
#         cache-control: public, max-age=31536000, immutable
```

Document this in the commit body; do not block the plan on live infra.

- [ ] **Step 4: Commit**

```bash
git add infra/preview-worker/src/index.js
git commit -m "feat(preview-worker): serve /packages/ .iso objects with CORP (#288)"
```

---

### Task 10: Sample disc build script + fixture + registry values

A deterministic build script regenerates the sample `.iso`, prints its sha256/size for the registry, and writes a repo fixture the E2E serves same-origin.

**Files:**
- Create: `scripts/build-sample-iso-package.mjs`
- Create: `test-fixtures/sample-disc.iso` (build output, committed for the E2E)
- Modify: `js/packages/registry.js` (real `bytes` + `sha256`)
- Test: `scripts/build-sample-iso-package.test.js` (determinism)

**Interfaces:**
- Consumes: `buildIso` (`js/vfs/iso-builder.js`), `sha256Hex` (Task 2).
- Produces: `test-fixtures/sample-disc.iso`; registry `sample.bytes`/`sample.sha256` set to the real values.

- [ ] **Step 1: Write the build script**

```js
// scripts/build-sample-iso-package.mjs
// Regenerates test-fixtures/sample-disc.iso — the "Sample Disc" package
// used to prove the disc-install pipeline (issue #288). Deterministic:
// re-running on a clean tree produces a byte-identical file. Prints the
// size + sha256 to paste into js/packages/registry.js, and is the artifact
// uploaded to R2 at packages/sample/<version>.iso.
//
//   bun scripts/build-sample-iso-package.mjs
import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const image = buildIso({
  volumeLabel: "Sample Disc",
  files: {
    "/README.txt":
      "SAMPLE DISC\n===========\n\nThis disc was installed on demand from the package archive\nand mounted read-only at /Discs/Sample Disc.\n",
    "/extras/About.txt": "Installed via ensureDisc('sample'). Eject me when done.\n",
  },
  joliet: true,
  rockRidge: true,
});

const out = fileURLToPath(new URL("../test-fixtures/sample-disc.iso", import.meta.url));
writeFileSync(out, image);
console.log("wrote", out, image.length, "bytes");
console.log("sha256", await sha256Hex(image));
```

- [ ] **Step 2: Write the determinism test**

```js
// scripts/build-sample-iso-package.test.js
import { test, expect } from "bun:test";
import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";

const FILES = {
  "/README.txt":
    "SAMPLE DISC\n===========\n\nThis disc was installed on demand from the package archive\nand mounted read-only at /Discs/Sample Disc.\n",
  "/extras/About.txt": "Installed via ensureDisc('sample'). Eject me when done.\n",
};

test("sample disc build is deterministic", async () => {
  const a = buildIso({ volumeLabel: "Sample Disc", files: FILES, joliet: true, rockRidge: true });
  const b = buildIso({ volumeLabel: "Sample Disc", files: FILES, joliet: true, rockRidge: true });
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});
```

- [ ] **Step 3: Run the determinism test**

Run: `bun test scripts/build-sample-iso-package.test.js`
Expected: PASS.

- [ ] **Step 4: Generate the fixture and capture its size + hash**

```bash
mkdir -p test-fixtures
bun scripts/build-sample-iso-package.mjs
```
Expected output: `wrote …/test-fixtures/sample-disc.iso <N> bytes` and `sha256 <hex>`. Record `<N>` and `<hex>`.

- [ ] **Step 5: Put the real values in the registry**

In `js/packages/registry.js`, set the `sample` entry's `bytes: <N>` and `sha256: "<hex>"` from Step 4.

- [ ] **Step 6: Re-run the registry test (it asserts non-empty fields)**

Run: `bun test js/packages/registry.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add scripts/build-sample-iso-package.mjs scripts/build-sample-iso-package.test.js test-fixtures/sample-disc.iso js/packages/registry.js
git commit -m "feat(packages): deterministic sample-disc build + fixture + registry hash (#288)"
```

---

### Task 11: End-to-end Playwright verification + screenshots

Drive the real app: install via the core against a same-origin fixture, read disc contents, re-insert without fetching, eject, confirm uninstall is permitted, and screenshot the wizard. Same-origin fetch avoids CORP/CORS complexity in the sandbox; the real R2 URL is verified manually in Task 9.

**Files:**
- Create: `scripts/e2e/disc-install.mjs` (standalone Playwright driver)
- Create: `.screenshots/feat-disc-package-system/setup-wizard.webp` + `.md` sidecar (captured during the run)

**Interfaces:**
- Consumes: `ensureDisc`/`installCore` (`js/packages/install.js`), `verifyBytes`, `vfs` (`js/vfs/index.js`), `mountIso`/`ejectIso` (`js/vfs/iso-mount.js`), `installer.installerUI()` (Task 7).

- [ ] **Step 1: Ensure a no-store dev server is running**

```bash
python3 dev-server.py 8099 &
```
(If Eric has one running, reuse that port instead.)

- [ ] **Step 2: Write the E2E driver**

```js
// scripts/e2e/disc-install.mjs
// Usage: node scripts/e2e/disc-install.mjs http://localhost:8099
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:8099";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });
await page.evaluate(() => localStorage.setItem("yore.boot.mobileWarningDismissed", "1"));

// 1. Install via installCore against the same-origin fixture, with a fake UI
//    (the wizard window is screenshotted separately in step 3).
const result = await page.evaluate(async (base) => {
  const { installCore } = await import("/js/packages/install.js");
  const { verifyBytes, sha256Hex } = await import("/js/packages/verify.js");
  const vfs = await import("/js/vfs/index.js");
  const { mountIso, ejectIso } = await import("/js/vfs/iso-mount.js");

  // Compute the fixture's real hash so the entry matches what we serve.
  const buf = new Uint8Array(await (await fetch(base + "/test-fixtures/sample-disc.iso")).arrayBuffer());
  const sha = await sha256Hex(buf);
  const entry = {
    pkgId: "sample", title: "Sample Disc", isoName: "sample.iso",
    url: base + "/test-fixtures/sample-disc.iso", bytes: buf.length,
    sha256: sha, version: 1, volumeName: "Sample Disc",
  };

  let fetches = 0;
  const countingFetch = (...a) => { fetches++; return fetch(...a); };
  const recordingUi = {
    begin: () => ({ signal: new AbortController().signal }),
    progress: () => {}, async fail() { return "cancel"; },
    async confirmUpdate() { return "update"; }, async finish() {},
  };
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean); let cur = "";
    for (const p of parts) { cur += "/" + p; if (!(await vfs.stat(cur))) await vfs.mkdir(cur); }
  };
  const deps = { stat: vfs.stat, mkdirp, write: vfs.write, mountIso, verify: verifyBytes, ui: recordingUi, fetchImpl: countingFetch };

  const mountPath = await installCore(entry, deps);
  const readme = await (await vfs.readBlob(mountPath + "/README.txt")).text();
  const isoStat = await vfs.stat("/Home/Library/Discs/sample.iso");
  const firstFetches = fetches;

  // 2. Re-insert: second call must not fetch (file present, version matches).
  await installCore(entry, deps);
  const secondFetches = fetches;

  // 3. Eject: disc leaves /Discs, .iso persists.
  ejectIso(mountPath);
  const afterEjectMount = await vfs.stat(mountPath);
  const afterEjectFile = await vfs.stat("/Home/Library/Discs/sample.iso");

  // 4. Uninstall must be permitted through the shell (carve-out).
  const deletable = vfs.isUserReadOnly("/Home/Library/Discs/sample.iso") === false;

  return {
    mountPath, readmeHead: readme.slice(0, 11), hasIso: !!isoStat,
    firstFetches, secondFetches, ejectedMount: !afterEjectMount,
    isoStillThere: !!afterEjectFile, deletable,
  };
}, BASE);

console.log(JSON.stringify(result, null, 2));

const checks = [
  ["mounted at /Discs", result.mountPath === "/Discs/Sample Disc"],
  ["README readable", result.readmeHead === "SAMPLE DISC"],
  ["iso persisted", result.hasIso === true],
  ["install fetched once", result.firstFetches === 1],
  ["re-insert did not fetch", result.secondFetches === result.firstFetches],
  ["eject removed mount", result.ejectedMount === true],
  ["iso survives eject", result.isoStillThere === true],
  ["uninstall permitted", result.deletable === true],
  ["no page errors", errors.length === 0],
];
let failed = 0;
for (const [name, ok] of checks) { console.log(ok ? "PASS" : "FAIL", name); if (!ok) failed++; }
if (errors.length) console.log("page errors:", errors);

await browser.close();
process.exit(failed ? 1 : 0);
```

- [ ] **Step 3: Run the E2E driver**

Run: `node scripts/e2e/disc-install.mjs http://localhost:8099`
Expected: every line `PASS`, exit 0. If `mounted at /Discs` fails because the disc contents don't read, revisit the `rootName` note in Task 5 (use `rootName: name`).

- [ ] **Step 4: Capture the Setup wizard screenshot**

Add a second driver (or extend the one above) that drives the real wizard UI and screenshots it:

```js
// scripts/e2e/disc-wizard-shot.mjs — run after the dev server is up.
import { chromium } from "playwright";
const BASE = process.argv[2] || "http://localhost:8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });
await page.evaluate(async () => {
  const { loadAppModule } = await import("/js/app-registry.js");
  const installer = await loadAppModule("installer");
  const ui = installer.installerUI();
  ui.begin({ title: "Sample Disc", totalBytes: 1_000_000 });
  ui.progress(620_000);
});
await page.waitForSelector('yore-window[app="installer"]');
await page.locator('yore-window[app="installer"]').screenshot({ path: ".screenshots/feat-disc-package-system/setup-wizard.webp" });
await browser.close();
```

```bash
mkdir -p .screenshots/feat-disc-package-system
node scripts/e2e/disc-wizard-shot.mjs http://localhost:8099
```

- [ ] **Step 5: Write the screenshot sidecar**

```bash
cat > .screenshots/feat-disc-package-system/setup-wizard.md <<'EOF'
# Setup wizard (disc install progress)

**Shows:** the retro Setup wizard mid-download, installing "Sample Disc".
**Area:** js/apps/installer/
**Used in:** issue #288 · commit <sha8>
**Captured:** 2026-06-23

![Setup wizard at 62%](./setup-wizard.webp)
EOF
```

- [ ] **Step 6: Surface the screenshot to Eric**

Use `SendUserFile` with `.screenshots/feat-disc-package-system/setup-wizard.webp`.

- [ ] **Step 7: Run all four CI gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add scripts/e2e/disc-install.mjs scripts/e2e/disc-wizard-shot.mjs .screenshots/feat-disc-package-system/setup-wizard.webp .screenshots/feat-disc-package-system/setup-wizard.md
git commit -m "test(packages): e2e disc install/eject/uninstall + wizard screenshot (#288)"
```

---

### Task 12: Wire one real consumer (optional demo) + open PR

Prove the seam from an app's perspective and open the PR. Since the spec keeps real migrations out of scope, the "consumer" is a minimal demonstration: a Start-menu-launchable "Sample Disc" alias that calls `ensureDisc('sample')` and opens the mounted volume in Filer. Skip if Eric prefers the mechanism land alone.

**Files:**
- (Optional) a tiny launcher — confirm approach with Eric before adding.

- [ ] **Step 1: Decide with Eric whether to ship a demo consumer or land the mechanism alone.**

- [ ] **Step 2: Open the PR**

```bash
git push -u origin feat/disc-package-system
gh pr create --title "feat(packages): on-demand disc package system (#288)" --body "$(cat <<'EOF'
Implements the disc package system from issue #288 (design: docs/superpowers/specs/2026-06-23-disc-package-system-design.md).

- `js/packages/registry.js` — in-repo catalog
- `js/packages/install.js` — `ensureDisc(pkgId)` + tested install state machine
- `js/packages/verify.js` — sha256 verification
- `js/apps/installer/` — retro Setup wizard
- `js/vfs/iso-mount.js` — optional `/Discs` base; `js/vfs/index.js` — Discs writable for uninstall
- `infra/preview-worker` — `/packages/` route with CORP
- sample-disc build script + e2e

![Setup wizard](https://github.com/codebutler/pc/blob/<full-sha>/.screenshots/feat-disc-package-system/setup-wizard.webp?raw=true)
<sub>Provenance: `.screenshots/feat-disc-package-system/setup-wizard.md`</sub>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```
Replace `<full-sha>` with `git rev-parse HEAD` after the screenshot commit.

---

## Self-Review

**1. Spec coverage:**
- Packages are `.iso` → Tasks 1, 5, 10. ✓
- Stored at `/Home/Library/Discs/` as userFS files → Task 4 (`write`), Task 6 (carve-out). ✓
- Mounted read-only at `/Discs/<vol>` → Task 5. ✓
- On-demand `ensureDisc(pkgId)` → Tasks 4, 8. ✓
- Retro Setup wizard → Task 7. ✓
- In-repo type-checked registry → Task 1. ✓
- R2 via preview-worker, `packages/<id>/<version>.iso`, CORP → Task 9. ✓
- Reproducible build script, hash in registry → Task 10. ✓
- Eject (unmount, bytes stay) → reuses `ejectIso`, verified Task 11. ✓
- Uninstall = delete `.iso` in Filer → Task 6 (carve-out), verified Task 11. ✓
- No auto-remount → nothing mounts on boot; only `ensureDisc` mounts. ✓
- First package = sample disc; real migrations deferred → Tasks 10–11; Task 12 keeps demo optional. ✓
- Error handling (offline/404, hash mismatch, quota, cancel, update prompt, concurrent calls) → `installCore` (Task 4) covers 404/mismatch/cancel/update; quota surfaces via the same `fail()` path (a `QuotaExceededError` from `write` is caught and shown). Concurrent-call dedup: **gap** — see note below.
- Testing (bun unit + Playwright e2e + screenshots) → Tasks 1–4, 10 (unit), 11 (e2e/visual). ✓

**Gap found & resolved:** the spec calls for an in-flight `Map<pkgId, Promise>` so concurrent `ensureDisc` calls share one download. Add this to Task 8's `ensureDisc` (wrap the body): keep a module-level `const inflight = new Map()`; `if (inflight.has(pkgId)) return inflight.get(pkgId)`; store the promise and `finally(() => inflight.delete(pkgId))`. This is module-level *service* state (allowed — like the cross-app registries), not app state. **Action:** implementer adds this wrapper in Task 8 Step 1.

**2. Placeholder scan:** Task 1 uses deliberate temporary registry values, explicitly replaced in Task 10 — flagged inline, not a dangling TODO. No other placeholders.

**3. Type consistency:** `ensureDisc`, `installCore`, `downloadStream`, `CancelError`, `getPackage`, `listPackages`, `sha256Hex`, `verifyBytes`, `mountIso(entry,{base})`, `ejectIso`, the `ui` method set (`begin`/`progress`/`fail`/`confirmUpdate`/`finish`), and the userFS record fields (`pkgVersion`, `kind:'disc'`, `versioning:false`) are used consistently across Tasks 1, 2, 3, 4, 5, 7, 8, 11. The `deps` shape in Task 4's tests matches Task 8's wiring (`stat/mkdirp/write/mountIso/verify/ui/fetchImpl`). ✓
