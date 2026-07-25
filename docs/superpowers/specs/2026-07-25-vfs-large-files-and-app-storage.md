# VFS large files, Machines persistent disks, and app storage hygiene

**Date:** 2026-07-25  
**Status:** DRAFT — review gate (Eric) before implementation  
**Related:** Machines persistent disks (conversation), image-store (#605 / #611),
no-DOM / capability hosts (#627, `docs/superpowers/specs/2026-07-22-627-phase3-capability-hosts.md`)

---

## 0. Motivation

Three related smells, one direction:

1. **Large-file I/O is an app concern today.** Machines' `image-store.ts`
   reimplements 64 MiB segmentation, resume, `versioning: false`, quota
   headroom, and composite `Blob` assembly on top of plain `vfs.write`. That
   is filesystem work. The next consumer (per-VM disk overlays, RAM
   snapshots, Wire partials, …) would copy-paste it again.

2. **Machines has no VirtualBox-style persistent disks.** Shared base images
   persist under `/Home/Library/Machines`; guest writes go to a session COW
   overlay (QEMU `snapshot=on`) or ride inside a RAM save-state (v86 / Mini
   vMac). Snapshots themselves bypass VFS and live in a private IndexedDB
   (`cb-machines`).

3. **Apps open IndexedDB (and raw `localStorage`) themselves.** That breaks
   the same boundary the no-DOM gate is enforcing for UI: programs should
   compose platform seams, not browser storage APIs. Today three apps own
   IDB databases directly; many more call `localStorage` despite
   `js/app-state.ts` already existing as a prefs wrapper.

This doc proposes the filesystem + storage seams, the Machines migration onto
them, and a phased cleanup so apps stop talking to browser storage APIs.

---

## 1. Locked decisions (approve before code)

| # | Decision | Default in this draft |
|---|---|---|
| L1 | Large-file storage is a **VFS responsibility**, exposed first as an explicit `writeLarge` / `readLarge` path (not silently inside every `vfs.write`). | **Yes** |
| L2 | A future follow-up may make ordinary `vfs.write({ blob })` auto-route into `writeLarge` above a size threshold ("Just Work"). Out of scope for v1. | **Defer** |
| L3 | Machines **base images, per-VM disk overlays, and RAM snapshots** all live under VFS (`/Home/Library/Machines/…`). No app-owned IDB for bytes. | **Yes** |
| L4 | Disk persistence ≠ save-state. Overlay (mutable disk) and snapshot (RAM/device) are separate artifacts; hardware changes may discard snapshot without wiping disk (and vice versa via "Reset Hard Disk"). | **Yes** |
| L5 | Apps **must not** call `indexedDB` / open IDB databases. Only platform / shared services under `js/vfs/`, `js/identity*`, `js/net-*`, `js/nostr/`, `js/chirp/`, `js/beacon/` (etc.) may. | **Yes** |
| L6 | Apps **must not** call `localStorage` / `sessionStorage` directly. Prefs go through a platform prefs seam (today: `js/app-state.ts` `storage`; later may move under `sdk/platform/`). Debug flags (`cb.*.*Debug`) go through the same seam. | **Yes** |
| L7 | Structured app data that is **not** a user-visible file (Buzz messages, Wire partial metadata, …) does **not** get a new IDB wrapper inside the app — it either becomes VFS files under `/Home/Library/…`, or a shared **platform structured-store** seam owned outside `js/apps/`. | **Yes** (pick per app in phases) |
| L8 | DOM input/canvas/engine cleanup stays on the #627 track. This plan only adds the **storage** half of "apps don't touch browser APIs"; it does not re-litigate EngineHost / KeySample. | **Yes** |
| L9 | No backwards compatibility for Machines' `cb-machines` IDB once migrated — wipe / ignore on first boot of the new code (pc is a toy). Same posture as Chirp's Nostr cutover. | **Yes** |
| L10 | Filer-visible layout under `/Home/Library/Machines` is acceptable (and desirable): delete folder = uninstall / forget VM bits. | **Yes** |

**Review checkpoint:** edit the table, then say go.

---

## 2. Current state (evidence)

### 2.1 VFS

- `userFS` (`js/vfs/user-fs.ts`): one path → one IDB record in `cb-vfs`, payload
  often a `Blob`. Chromium stores Blobs as real disk files; there is **no**
  streaming write, append, sparse update, or automatic chunking.
- Overwrite snapshots the prior full record into `versions` unless
  `versioning: false`.
- `vfs.readBlob` / `readURL` already abstract backing; callers need not know
  IDB.

### 2.2 Machines image-store (the pattern to hoist)

```
/Home/Library/Machines/<imageId>/
  image.json          # { url, size, chunkSize, segmentSize, name }
  seg-0.bin …         # ≤64 MiB each, versioning: false
```

Resume = skip segments whose size matches the plan. Read = `new Blob(parts)`
(composite, no copy). Quota guard via `navigator.storage.estimate` + 256 MiB
headroom. Path already carved out in `USER_WRITABLE_EXCEPTIONS`.

### 2.3 Machines snapshots / VM records

`js/apps/machines/store.ts` opens `cb-machines` directly:

- `vms` — metadata (name, profile, overrides, …)
- `snapshots` — opaque `Blob` per `vmId` (full guest RAM for v86/QEMU;
  full disk for Mini vMac)

### 2.4 App-direct IndexedDB (under `js/apps/`)

| App module | DB | Purpose |
|---|---|---|
| `machines/store.ts` | `cb-machines` | VM metadata + RAM snapshots |
| `buzz/storage.ts` | `cb-chat` | buddies, messages, roomMeta, warnings |
| `wire/partials-db.ts` | `wire` | resumable download partials (`Blob` + metadata) |

Everything else that opens IDB lives in **shared services** (VFS, identity,
net-web, net-fs, nostr audit, chirp service, beacon service, host-mount) —
those stay platform-owned under L5.

### 2.5 Prefs / localStorage

`js/app-state.ts` already wraps get/set/bool/number/json with try/catch.
Many apps still call `localStorage` raw (executor settings, flash/retro
recents, egg, chopper mute, butler prefs, atlas overlays, buzz script KV,
internals registry driver, debug flags, …). Internals' Registry tab is a
special case: it *is* a localStorage browser — it should keep using a
platform prefs API, not the global directly.

---

## 3. VFS large-file API (`writeLarge`)

### 3.1 Goals

- Bounded IDB transactions (~64 MiB segments by default).
- Resume after cancel / crash (completed segments kept).
- No version-history bloat (`versioning: false` on every segment + manifest).
- Composite read without copying into one giant ArrayBuffer.
- Single implementation for Machines images, VM disks/snapshots, and later
  Wire / anyone else.
- **Explicit** API for v1; ordinary `write` unchanged until a later "Just
  Work" pass (L2).

### 3.2 On-disk layout

Logical path `P` is a **directory** representing one large file:

```
P/
  .large.json     # manifest (see below)
  seg-0.bin
  seg-1.bin
  …
```

Manifest (v1):

```ts
interface LargeFileManifest {
  version: 1;
  /** Total logical size in bytes. */
  size: number;
  /** Segment target size (last segment may be shorter). */
  segmentSize: number;
  mime?: string;
  /** App-private metadata (e.g. Machines image url / chunkSize). */
  meta?: Record<string, unknown>;
  /** True when every segment is present and sized correctly. */
  complete: boolean;
}
```

Why a directory (not a magic record type) for v1:

- Matches today's image-store layout (cheap migrate).
- Filer/Trash already understand folders; delete `P` = forget the file.
- No userFS schema migration.

**Future "Just Work" (L2):** introduce a `type: "large-file"` record (or hide
`seg-*` from `list` via a VFS plugin) so Filer shows one icon. Not required
to ship `writeLarge`.

### 3.3 Public API (sketch)

Module: `js/vfs/large-file.ts` (pure helpers bun-tested; IDB only via
`vfs/index` writes). Re-exported from `js/vfs/index.ts`.

```ts
export interface WriteLargeProgress {
  written: number;
  total: number;
}

export interface WriteLargeOpts {
  size: number;
  segmentSize?: number;          // default 64 MiB
  mime?: string;
  meta?: Record<string, unknown>;
  signal?: AbortSignal;
  onProgress?: (p: WriteLargeProgress) => void;
  /** Drop existing segments/manifest and start clean. Default: resume. */
  replace?: boolean;
}

/** Produce bytes for [start, end). Called only for missing segments. */
export type LargeSource =
  | Blob
  | AsyncIterable<Uint8Array>
  | ((range: { start: number; end: number; signal?: AbortSignal }) => Promise<BlobPart>);

export async function writeLarge(
  path: string,
  source: LargeSource,
  opts: WriteLargeOpts,
): Promise<void>;

/** Assemble a composite Blob, or null if missing/incomplete. */
export async function readLarge(path: string): Promise<Blob | null>;

export async function largeFileStat(path: string): Promise<{
  size: number;
  segmentSize: number;
  written: number;
  complete: boolean;
  mime?: string;
  meta?: Record<string, unknown>;
} | null>;

export async function removeLarge(path: string): Promise<void>; // trash or rm tree

/** Quota helper (moved out of image-store). */
export async function storageQuotaShortfall(bytesNeeded: number): Promise<string | null>;
```

**Read path integration:** `vfs.readBlob(path)` detects a `.large.json` child
(or `path/.large.json` when `path` is the directory) and delegates to
`readLarge`, so callers that already use `readBlob` keep working once a tree
is a large-file. `stat(path)` on the directory can surface `size` from the
manifest (optional polish).

**Writable backends only** — same EROFS rules as `write`.

### 3.4 Source modes

| Source | Use |
|---|---|
| `Blob` | Snapshot flush, Mini vMac disk, small whole files |
| `AsyncIterable<Uint8Array>` | Streaming producers |
| Range function `(start,end) => bytes` | Machines part-URL downloads (today's fetch-per-part), sparse rebuilds |

`writeLarge` plans segments `[0, size)` at `segmentSize`, skips any segment
file whose byte length matches, fetches/writes the rest, then sets
`complete: true`.

### 3.5 Sparse / random updates (disk overlays) — phase 1b

VirtualBox-style disks need **dirty extents**, not only sequential fill:

```ts
export async function writeLargeRanges(
  path: string,
  ranges: AsyncIterable<{ offset: number; data: Uint8Array }>,
  opts: { size: number; segmentSize?: number; meta?: … },
): Promise<void>;
```

Semantics:

- Manifest declares logical `size` (base image size).
- Only touched segments exist on disk (sparse).
- Read = for each byte range: overlay segment if present, else **base**
  (supplied by caller or `meta.basePath` / Machines base url → image store).

v1 of Machines persistent disk can ship with "flush whole overlay blob /
segmented" if sparse is not ready; sparse is the durable design point and
should land before advertising Windows-sized persistent disks as done.

### 3.6 Tests / gates

- Pure: segment plan, resume skip, assemble, replace vs resume — `bun test`
  on `js/vfs/large-file.test.ts` with a fake fs or the existing test IDB
  patterns if any.
- Integration: write 3 segments, abort mid-way, resume, `readLarge` size
  matches.
- `versioning: false` asserted on written records.
- Document in `CLAUDE.md` App SDK / VFS section: large binaries use
  `writeLarge`, not raw `write`.

---

## 4. Machines on VFS

### 4.1 Layout

```
/Home/Library/Machines/
  <imageId>/                     # shared bases (migrate onto writeLarge)
    .large.json                  # was image.json — see §4.2
    seg-*.bin
  vms/<vmId>/
    vm.json                      # was IDB `vms` row
    disks/hda/                   # persistent overlay (writeLarge / writeLargeRanges)
      .large.json                # meta: { baseUrl, slot: "hda", format }
      seg-*.bin                  # dirty segments only (sparse)
    snapshot/                    # RAM save-state (writeLarge from Blob)
      .large.json
      seg-*.bin
```

Delete VM = `moveToTrash(/Home/Library/Machines/vms/<vmId>)`.  
Reset Hard Disk = remove `disks/hda/`.  
Discard saved state = remove `snapshot/`.

### 4.2 Migrate image-store

- Replace hand-rolled segment loop with `writeLarge(dir, rangeFn, { size, meta })`.
- Keep Machines-specific helpers in `image-store.ts`: `partUrlFor`,
  `v86StreamedAssets`, `imageStoreId`, parallel part fetch window, download
  UI progress (`partsDone` can map from bytes).
- Manifest: either keep writing `image.json` **and** `.large.json` during a
  short bridge, or put Machines fields entirely in `.large.json` `meta`
  (`url`, `chunkSize`, `name`) and teach `listInstalledImages` to read that.
  Prefer **one** manifest (`.large.json`) to avoid drift.
- `getInstalledImage` → `readLarge` / `readBlob`.
- `quotaShortfall` → `storageQuotaShortfall`.

**Compat:** L9 — incomplete old trees without `.large.json` can be detected
and either re-downloaded or one-shot upgraded by writing a manifest from
`image.json` + existing `seg-*` names (cheap).

### 4.3 Migrate VM store off `cb-machines`

- `vm.json` via ordinary `vfs.write` (small JSON, `versioning: false` optional).
- `saveSnapshot` / `loadSnapshot` → `writeLarge` / `readLarge` under
  `…/snapshot/`.
- `listVms` = list `vms/*` + parse `vm.json`.
- On first launch after upgrade: ignore / deleteDatabase(`cb-machines`)
  (boot-session already has a DB wipe helper pattern).

### 4.4 Persistent disks (backends)

Contract additions (`backend-types.ts`):

```ts
// VmHandle
flushDisk?(): Promise<void>;   // write overlay to VFS (power-off)
// boot(..., { savedState?, diskOverlay? })
```

Phased backend work (after VFS seams exist):

| Phase | Backend | Behavior |
|---|---|---|
| D1 | **v86** | Extract dirty block map on power-off → `writeLargeRanges`; on boot replay onto async buffer over base Blob. Highest ROI. |
| D2 | **QEMU** | Replace ephemeral `snapshot=on` with persisted overlay (qcow2 file flushed via `writeLarge`, or custom dirty journal matching D1). Reattach same overlay on save-state restore. |
| D3 | **Mini vMac** | Move full-disk blob from "snapshot" into `disks/hda/` (it already is a disk). Snapshot folder unused or used only if real CPU state appears later. |
| D4 | **TinyEMU** | Optional persist of sector_table; else keep ephemeral + 9p. |

UX: Reset Hard Disk, disk bytes in Images/Settings, quota warnings before
growth, help.md rewrite ("writes persist per VM; base image stays pristine").

### 4.5 Power-off ordering

```
guest shutdown grace (existing)
→ handle.flushDisk?.()
→ handle.saveState() → writeLarge(snapshot/)
→ handle.destroy()
```

Failure policy: disk flush errors surface in status bar and **block**
destroy only if we can't guarantee consistency; snapshot failure can warn
but still tear down (today's leak-avoidance for TinyEMU empty blob stays).

---

## 5. App storage hygiene (no IDB / no raw Web Storage in apps)

### 5.1 Taxonomy

| Kind | Examples | Seam | Not allowed in `js/apps/` |
|---|---|---|---|
| **User files / large blobs** | OS images, VM disks, snapshots, Wire payload bytes | **VFS** (`write` / `writeLarge`) | `indexedDB`, parallel blob stores |
| **Prefs / small KV** | mute, recents, model id, debug flags | **`storage` prefs API** (`js/app-state.ts` → later `sdk/platform/prefs`) | raw `localStorage` / `sessionStorage` |
| **Structured private DB** | Buzz messages by scope, buddy list | **Platform structured store** *or* VFS JSON/logs under `/Home/Library/<App>/` | app-local `indexedDB.open` |
| **System identity / net** | keypair, net-web KV, nostr audit | Existing service modules (`js/identity-storage`, …) | N/A (not apps) |

### 5.2 Prefs seam

Short term (this workstream):

1. Expand `js/app-state.ts` as needed (typed `getJson` generics; `onChange`
   for Internals / multi-tab if missing).
2. Migrate raw `localStorage` call sites in apps to `storage.*`.
3. Gate: oxlint / custom check — **no** `localStorage` / `sessionStorage`
   under `js/apps/**` except a single platform bridge file if we move the
   wrapper into `sdk/platform/prefs.ts` later.

Debug flags keep the `localStorage["cb.…Debug"]="1"` **user** workflow, but
code reads them via `storage.getBool("cb.machines.mouseDebug")` etc.

Internals Registry: read/write through the prefs seam; the UI remains a
key/value browser.

### 5.3 Kill app-owned IDB (concrete)

| Offender | Destination | Notes |
|---|---|---|
| `machines/store.ts` | VFS §4 | Snapshots via `writeLarge`; `vm.json` small writes |
| `wire/partials-db.ts` | VFS `/Home/Library/Wire/partials/<reqId>/` via `writeLarge` + `meta.json` | Natural fit; resume = large-file resume |
| `buzz/storage.ts` | **Either** (A) hoist module to `js/buzz/storage.ts` as a **shared service** (like `js/chirp/store.ts`) so the app only calls a DOM-free API, **or** (B) VFS under `/Home/Library/Buzz/…` | (A) is smaller change and keeps indexes; (B) is purist filesystem. **Recommend A for Buzz** (chat is a DB, not a folder of files), with the IDB wrapper living **outside** `js/apps/` |

Gate: custom check or tsconfig — `indexedDB` identifier forbidden under
`js/apps/**` (webworker lib currently allows it; today Machines even comments
that IDB is "legal under the app no-DOM gate" — that comment is exactly what
we reverse).

### 5.4 Platform structured-store (optional shared primitive)

If more apps need indexes beyond "JSON file in Library":

```ts
// js/structured-store.ts or sdk/platform/structured-store.ts
openStore(name: string, version: number, upgrade: …): StoreHandle
// thin typed wrapper; ONLY this module calls indexedDB.open
```

Buzz (if not VFS), future mail caches, etc. consume it. **Apps still never
see `IDBDatabase`.** Do not build this until Buzz migration proves a second
consumer — avoid a framework for one call site.

### 5.5 Relation to #627 (DOM)

#627 removes DOM **elements/events** from programs (EngineHost, KeySample,
CanvasSurface, …). This plan removes DOM **storage** APIs from programs.

Together, the rule becomes:

> Under `js/apps/`, no browser platform types except what toolkit /
> `sdk/platform` / VFS / prefs seams hand you. No `document`, no
> `HTMLElement`, no `indexedDB`, no `localStorage`.

Drivers listed in `tsconfig.drivers.json` remain the transitional escape
hatch for element hosting until #627 capability hosts finish — **not** for
storage. Storage escapes are closed by this plan.

---

## 6. Phased delivery

### Phase 0 — Spec lock

- Eric approves §1 locked decisions (especially L3, L5, L7 Buzz choice, L9).

### Phase 1 — VFS `writeLarge` (+ `readLarge`, stat, quota helper)

- Implement `js/vfs/large-file.ts`, export from `vfs/index`.
- `readBlob` delegation for large-file dirs.
- Bun tests; CLAUDE.md / VFS docs blurb.
- **No Machines behavior change yet** (optional: image-store not migrated in
  the same PR if we want a thin vertical slice).

### Phase 2 — Machines image-store → `writeLarge`

- Delete segment machinery from `image-store.ts`; keep part-URL / catalog
  helpers + download orchestration.
- Manifest unified on `.large.json`.
- Manual / Playwright: download resume still works; Images sheet lists;
  boot from installed image.

### Phase 3 — Machines VM records + snapshots → VFS

- `vm.json` + `snapshot/` via `writeLarge`.
- Delete `cb-machines` usage; wipe on boot.
- Power-off path unchanged externally; persistence moves.

### Phase 4 — Prefs hygiene gate

- Migrate app `localStorage` → `storage.*`.
- Lint/gate: ban raw Web Storage under `js/apps/**`.

### Phase 5 — Ban app IDB + migrate Wire / Buzz

- Wire partials → VFS `writeLarge`.
- Buzz storage → hoist to `js/buzz/` (recommended) or VFS.
- Gate: ban `indexedDB` under `js/apps/**`.

### Phase 6 — Persistent disks (Machines product)

- `writeLargeRanges` if not in Phase 1.
- D1 v86 overlay → D2 QEMU → D3 Mini vMac.
- UX + help.md.
- Optional: move snapshots discussion into Settings ("Save disk only" vs
  "Save disk + machine state").

### Phase 7 — (Later) Just Work

- `vfs.write` auto-`writeLarge` above threshold; Filer `large-file` type;
  hide `seg-*` implementation detail.

Each phase is its own PR-sized unit; Phase 1–2 can combine if small enough.

---

## 7. Non-goals

- OPFS / File System Access API as a second backing store (revisit only if
  IDB quota blocks real overlays).
- Cross-version migration of old `cb-machines` snapshots (L9).
- Making TinyEMU full save-state in this workstream.
- Replacing #627 capability-host work for canvas/keyboard.
- Transparent sparse files for arbitrary `vfs.write` callers in v1.

---

## 8. Risks / gotchas

| Risk | Mitigation |
|---|---|
| Overlay growth (Windows pagefile) blows quota | `storageQuotaShortfall`; Reset Hard Disk; sparse extents only |
| QEMU migration stream ≠ disk | Keep snapshot and disk separate; restore reattaches same overlay |
| Filer shows ugly `seg-*` trees | Accept for v1; Phase 7 hides |
| Buzz hoist vs VFS debate | Lock L7 in review (recommend service hoist) |
| `readBlob` on a large-file directory surprises callers | Document; `stat` reports type/size; image-store paths already are dirs |
| Double quota accounting during migrate | Wipe IDB snapshots when VFS copy exists; don't dual-write long |

---

## 9. Success criteria

- [ ] `writeLarge` / `readLarge` land with bun tests; image-store uses them
      (no private segment planner left in Machines except part-URL math).
- [ ] Machines VM metadata + snapshots live only under
      `/Home/Library/Machines`; `cb-machines` gone.
- [ ] Zero `indexedDB` references under `js/apps/`.
- [ ] Zero raw `localStorage` / `sessionStorage` under `js/apps/` (prefs seam
      only), enforced by a CI check.
- [ ] (Phase 6) At least one backend (v86) keeps guest disk writes across
      cold boot without a RAM snapshot.
- [ ] help.md and CLAUDE.md VFS section describe the seams.

---

## 10. Open questions for Eric

1. **Buzz (L7):** hoist `cb-chat` to `js/buzz/storage.ts` as a service, or
   force it onto VFS files?
2. **Phase packaging:** ship Phase 1 (`writeLarge` only) as its own PR for
   review, or combine with Phase 2 (image-store migrate)?
3. **Snapshot policy:** always write RAM snapshot on Power Off (current), or
   add a setting once disks persist ("disk only" for long-running Windows)?
4. **Filer UX now vs Phase 7:** okay that users see `seg-0.bin` inside
   Library/Machines folders until we add a `large-file` type?
5. **Prefs home:** keep growing `js/app-state.ts`, or create
   `sdk/platform/prefs.ts` immediately as part of Phase 4?

---

## Appendix A — API cheat sheet (target)

```ts
// Large binaries
import { writeLarge, readLarge, largeFileStat, storageQuotaShortfall } from "../../vfs/index.ts";

await writeLarge(path, blobOrRangeFn, { size, meta, signal, onProgress });
const blob = await readLarge(path);        // or readBlob(path)
await storageQuotaShortfall(size);         // null | reason

// Prefs
import { storage } from "../../app-state.ts";
storage.getBool("cb.machines.mouseDebug");
storage.setJson("cb-egg-state", state);

// Machines paths
// /Home/Library/Machines/<imageId>/          bases
// /Home/Library/Machines/vms/<vmId>/vm.json
// /Home/Library/Machines/vms/<vmId>/disks/hda/
// /Home/Library/Machines/vms/<vmId>/snapshot/
```

## Appendix B — Inventory to migrate (prefs / IDB)

**IDB in apps:** `machines/store.ts`, `buzz/storage.ts`, `wire/partials-db.ts`.

**Raw localStorage in apps (non-exhaustive; grep-driven in Phase 4):**
executor settings + debug, flash/retro recents, egg state/graveyard, chopper
mute, butler prefs, atlas overlays, buzz scripts, groove (partially on
app-state), amp, surf/weave, internals sys-driver, machines debug bridges,
hearts (via card-engine), etc.
