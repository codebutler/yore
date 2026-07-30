# Machines — a VirtualBox-style VM manager

**Status:** design approved, ready for implementation planning
**App id:** `machines` · **Label:** "Machines"
**Date:** 2026-06-21

## Summary

A new windowed app inspired by old-school VMWare / VirtualBox: a persistent
library of virtual machines you can boot, run, pause, and resume. Adding a VM
opens a **gallery** of preset OS options; pick one and it appears in your
library (no customization in v1 — defaults only).

Under the hood the app talks to a **pluggable backend interface** so different
emulators can be slotted in. **v1 ships exactly one backend — v86 (x86 PC)** —
with the abstraction designed so Mini vMac (68k Mac) and the infinitemac.org
engines (Basilisk II / DingusPPC) become follow-up specs that implement the
same interface without touching the manager shell.

## Goals / non-goals

**Goals**
- A manager window listing saved VMs with boot / pause / power-off / remove.
- A gallery of preset OS images (mirroring copy.sh/v86's curated set).
- Persistent VMs: state survives reload via the backend's snapshot support.
- Each running VM in its own draggable window; multiple can run at once.
- A backend abstraction clean enough that adding the Mac backends later is
  purely additive.

**Non-goals (v1)**
- No VM customization (RAM, disk size, devices) — defaults only.
- No Mac backends yet (Mini vMac, infinitemac) — separate future specs.
- No importing/exporting VM appliances, no networking config, no shared
  folders into the guest.
- VM records are not surfaced in the user VFS / Filer in v1 (possible later).

## Decisions (from brainstorming)

1. **Asset sourcing — remote content fetch, following the WASM-4 precedent.**
   OS disk images are fetched on-demand from their upstream host (copy.sh) at
   boot time, while the engine + BIOS + a small catalog stay vendored. This is
   **not a novel deviation** — it mirrors the established `js/apps/wasm4/`
   pattern (see "The remote-fetch pattern" below). The fetch is **scoped to OS
   images only**.
2. **Persistent library.** "Add VM" creates a saved record; disk/machine state
   persists across reloads via v86 `save_state()` snapshots.
3. **v86 only in v1.** Backend interface designed for the others; they ship
   later.
4. **Manager + per-VM windows.** One singleton manager window; each booted VM
   gets its own yore-window (`instanceKey = vm id`). Multiple VMs run
   concurrently.

## Architecture

### File layout

```
js/apps/machines/
  manifest.js          pure-data manifest (label "Machines", icon, etc.)
  index.js             create() factory — owns manager + per-VM window lifecycle, onQuit
  manager.js           library list + gallery UI (manager window body)
  vm-window.js         per-VM display window (screen container + VM toolbar)
  store.js             IndexedDB persistence (yore-vms): vms + snapshots stores
  backends/
    backend-types.js   JSDoc typedefs for the Backend + Profile + Handle interface
    registry.js        backend id -> module (v86, mock); the only place backends are listed
    v86.js             v86 backend implementation
    v86-catalog.js     v86 gallery profiles (pure data)
    mock.js            test/screenshot backend — static canvas, no network
  template.html
  style.css

vendor/v86/             libv86.js + v86.wasm + bios/seabios.bin + bios/vgabios.bin
                        (BSD-2; vendored per .claude/rules/vendoring.md)
```

### Backend interface

A backend module exports:

```js
// backend-types.js (JSDoc — these are the contracts the manager relies on)

/** @typedef {Object} Profile
 *  @property {string} id           stable profile id (gallery key)
 *  @property {string} name         display name ("FreeDOS", "KolibriOS")
 *  @property {string} description  one-line blurb for the gallery tile
 *  @property {string} icon         px- glyph class
 *  @property {object} config       backend-private boot config (image URLs, mem, …)
 */

/** @typedef {Object} VmHandle  // returned by boot()
 *  @property {() => void}        pause
 *  @property {() => void}        resume
 *  @property {() => void}        reset
 *  @property {() => Promise<Blob>} saveState   snapshot for persistence
 *  @property {() => void}        destroy       full teardown (power off)
 *  @property {() => void}        [sendCtrlAltDel]
 */

/** @typedef {Object} Backend
 *  @property {string}  id
 *  @property {string}  label
 *  @property {boolean} exclusive   true => only one instance at a time (acquire emscripten-slot)
 *  @property {() => Profile[]} catalog
 *  @property {(container: HTMLElement, profile: Profile, savedState?: Blob) => Promise<VmHandle>} boot
 */
```

The manager only ever calls `catalog()` and `boot()` and uses the returned
`VmHandle`. No v86 specifics leak into `manager.js` / `vm-window.js`.

- **v86** → `exclusive: false`. Plain JS+wasm; multiple instances allowed; does
  NOT use `emscripten-slot`.
- **Future emscripten-classic Mac engines** → `exclusive: true`. They acquire
  `emscripten-slot` at boot; the manager refuses to boot a second exclusive VM
  while one runs (and surfaces a "power off X first" dialog).

### Persistence — app-owned IndexedDB `yore-vms`

Two object stores (heavy binary state does not belong in the user-facing VFS):

- `vms`: `{ id, name, backendId, profileId, createdAt, lastBootedAt }` — small
  metadata, one record per library entry.
- `snapshots`: keyed by `vmId`, value is the v86 `save_state()` `Blob`.

`store.js` is the only module that touches IndexedDB. It exposes
`listVms() / createVm() / renameVm() / deleteVm() / saveSnapshot() /
loadSnapshot() / deleteSnapshot()`. Keep the pure parts (name dedup, record
construction) separable so they're `bun test`-able without IndexedDB at module
load.

### Lifecycle

- **Add VM:** New → gallery → pick profile → `createVm({ backendId, profileId,
  name })`. Name defaults to the profile name, deduped (`FreeDOS`, `FreeDOS 2`,
  …). Record appears in the library, powered off. No customization.
- **Boot:** open per-VM yore-window (`instanceKey = vm.id`), call
  `backend.boot(container, profile, snapshot?)`. On first boot the base image
  is fetched from the profile's remote URL (the documented exception).
- **Pause / Resume:** via the VM-window toolbar → `handle.pause/resume`.
- **Power off / window close:** `handle.saveState()` → `store.saveSnapshot()`,
  then `handle.destroy()`, then the window closes.
- **Resume after reload:** boot passes the stored snapshot →
  `restore_state` (re-creating the v86 machine from the profile config, then
  applying the snapshot).
- **Remove:** context-menu / toolbar Remove → `deleteVm` + `deleteSnapshot`
  (confirm dialog first).

## The remote-fetch pattern (precedent: `js/apps/wasm4/`)

pc is otherwise 100% self-contained (no CDN fetches — required for offline,
privacy, and COEP `require-corp`). `machines` follows the **same exception
already shipping in WASM-4**, which fetches game carts from `wasm4.org` while
keeping its runtime vendored. The shape to copy:

- **Vendor the engine + a small catalog, fetch the heavy content.** WASM-4
  vendors `vendor/wasm4/{wasm4.js, *.wasm, catalog.json}` (the 7.8 KB catalog
  is same-origin / offline) and fetches each cart at click-time from
  `https://wasm4.org/carts/<slug>.wasm`. `machines` does the analog: vendor
  `vendor/v86/` + the v86 profile catalog as local data, fetch each OS image
  from copy.sh at boot.
- **Three load paths, mirroring WASM-4's `launchOnlineCart` / `launchVfsCart`:**
  remote image (gallery profile), local VFS image (future "open my own disk"),
  and the `mock` backend (no network, for tests).
- **The `window.fetch` interceptor trick.** v86 fetches its own image bytes by
  URL internally (config `{ url, async, size }`), exactly like WASM-4's runtime
  fetching `cart.wasm`. If we need to hand v86 pre-downloaded bytes (e.g. to
  add progress UI or serve a VFS image), use the same scoped `window.fetch`
  shim WASM-4 uses around the boot call, restored immediately after.
- `index.js` / the v86 backend carry a top-of-file comment pointing at this
  precedent (the way `js/apps/retro/player.js` documents its opposite,
  block-all-remote policy).

**The one real unknown — copy.sh's headers.** WASM-4 works because wasm4.org is
*CORS-enabled and COEP-safe* (its responses are loadable under cross-origin
isolation). The single load-bearing risk for `machines` is whether **copy.sh
serves its v86 images with equivalent headers**. Under COEP `require-corp` a
cross-origin fetch is blocked unless the response carries
`Cross-Origin-Resource-Policy` or proper CORS. This **must be confirmed as the
first step of implementation** (see Plan note below); it cannot be exercised in
the locked-down sandbox and ultimately needs the `pr-preview` deploy. Fallbacks
if a host won't cooperate: drop that profile from the catalog, or vendor that
single small image locally (TIC-80's `BUNDLED_CARTS` approach).

## First de-risking step (before building the shell)

Confirm copy.sh image URLs are fetchable under cross-origin isolation:
`fetch()` a representative v86 image (e.g. FreeDOS) from a page served with
`COOP: same-origin` + `COEP: require-corp` (via `dev-server.py`) and verify the
bytes load rather than erroring on CORP/CORS. If copy.sh fails, pivot the
v1 catalog to images we can vendor locally (FreeDOS and similar small free
images) before writing the shell — this keeps the gallery real either way.

## UI

### Manager window (singleton, `app="machines"`)
- `yore-toolbar`: **New** · **Start** · **Pause** · **Power Off** · **Remove**
  (icons from `css/icons.css`; draw a `pc/` glyph if no clean existing one —
  one icon / one meaning).
- Body: list of VM rows (`.is-selected` for selection), each showing name,
  backend label, and status (`Powered Off` / `Running` / `Paused`). Status
  reflects whether a VM window is currently open/running.
- `yore-statusbar`: VM count / selected status.
- `yore-empty`: "No virtual machines yet — click New."
- **New** swaps the body (or opens an overlay panel within the window) to the
  **gallery**: a grid of tiles, each `paintGlyph` icon + name + one-line blurb.
  Clicking a tile creates the VM and returns to the library.

### Gallery contents (v86 catalog — pure data in `v86-catalog.js`)
A curated subset of copy.sh/v86's free, reasonably-sized profiles. Starting
set (final list pinned during implementation against what actually loads under
isolation): FreeDOS, a small Linux (e.g. Buildroot / Tinycore), KolibriOS,
ReactOS, Windows 1.01, Windows 3.x, SerenityOS, 9front, Haiku, Oberon. Each
entry: `{ id, name, description, icon, config }` where `config` holds the v86
image URL(s) + memory sizes + boot order.

### Per-VM display window (`app="machines"`, `instanceKey = vm.id`, title = VM name)
- Body: the backend's screen container (v86 renders a text screen + graphical
  canvas into elements we hand it — shadow DOM is fine since v86 takes element
  references, not selectors).
- `yore-toolbar`: **Pause/Resume** · **Reset** · **Ctrl-Alt-Del** · **Power Off**.
- Input: pointer-lock for relative mouse, canvas refocus so the guest keeps
  keyboard focus (pattern akin to `installCanvasRefocus`).
- Closing the window powers the VM off (snapshot + destroy).

## Lifecycle / teardown

- The app is *running* while the manager window OR any VM window is open.
  `maybeQuit` drops it when all are gone.
- `onQuit()`: destroy every running `VmHandle`, flush snapshots, close the
  IndexedDB connection, null cached refs.
- Per-VM window close → that VM powers off (it does not quit the app if the
  manager or another VM window is still open).

## Testing

- **`bun test` (pure leaf logic, no DOM/IndexedDB at module load):**
  - `v86-catalog.js` profile shape (every entry has id/name/description/icon/
    config; ids unique).
  - VM-name dedup + record construction (the pure half of `store.js`).
  - Backend-interface conformance: each registered backend exposes
    id/label/exclusive/catalog/boot.
- **Playwright (sandbox):** launch via the registry, open the gallery,
  add a VM, boot it with the **`mock` backend** (static canvas, no network) to
  exercise the full manager + VM-window shell deterministically; capture
  before/after screenshots per the project's screenshot convention.
- **PR preview deploy:** real v86 boot of at least one profile (remote image
  fetch under isolation) — the path the sandbox can't reach.

The `mock` backend is a real registered backend used only by tests/screenshots
(hidden from the production gallery, or gated behind a query param) so the shell
is verifiable without the network.

## Open items to settle during implementation
- Final pinned gallery list (which copy.sh images actually load under COEP
  isolation on the preview deploy).
- The `machines` / VM-screen icons (reuse an existing monitor/server glyph or
  draw one in `img/icons/yore/`).
- Whether the gallery is an in-window body swap or a small modal panel
  (lean: in-window body swap, back button to the library).
