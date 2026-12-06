# VFS incremental writes, Machines persistent disks, and app storage hygiene

**Issues:** #2558, #2559
**Date:** 2026-07-25  
**Status:** IN PROGRESS — Phase 1 done (#754); Phase 2 done (#757); Phase 5 (persistent disks) in flight 
**Related:** Machines persistent disks (conversation), image-store (#605 / #611),
no-DOM / capability hosts (#627)

---

## 0. Motivation

1. **Large-file I/O was an app concern.** Machines' `image-store` invented
   `seg-*.bin` trees on top of replace-only `vfs.write`. That's filesystem
   work — a real OS grows one file with write/append.
2. **IDB was never the problem.** Chromium stores Blobs as real on-disk files;
   multi-GB `Blob` puts are fine. Segmentation was about resume + peak memory
   during download, mislabeled as "bounded IDB transactions."
3. **Machines still lacks VirtualBox-style persistent disks** and keeps RAM
   snapshots in a private `yore-machines` IDB.
4. **Apps open IndexedDB / raw `localStorage` themselves** — same boundary
   smell as DOM-in-apps (#627).

---

## 1. Locked decisions (updated)

| #      | Decision                                                                                                                     | Status                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| L1     | VFS grows **one logical file** via incremental write (`openWrite`), not app-level `seg-*.bin` trees.                         | **Yes**                                      |
| L2     | ~~`writeLarge` with visible segment dirs~~ — **rejected**. Chromium already handles huge Blobs; we want POSIX-shaped append. | **Rejected**                                 |
| L3     | Machines base images, per-VM disk overlays, and RAM snapshots all live under VFS (`/Home/Library/Machines/…`).               | **Yes** (images + VM meta/snapshots + disks/hda) |
| L4     | Disk persistence ≠ save-state.                                                                                               | **Yes**                                      |
| L5–L10 | App storage hygiene (no app IDB / raw Web Storage) — unchanged intent; phased later.                                         | **Defer**                                    |

---

## 2. Phase 1 — `vfs.openWrite` (this change)

### API

```ts
const w = await vfs.openWrite(path, { append?: boolean, mime?: string, versioning?: boolean });
await w.write(chunk);      // append + persist
await w.truncate(n);       // shrink (resume alignment)
await w.close();           // or abort() to leave partial for resume
const blob = await vfs.readBlob(path);
```

- Default `versioning: false` (progressive writes must not snapshot every chunk).
- `append: true` resumes from durable size; `append: false` truncates/creates.
- Representation: file records may carry `blobs: Blob[]` (one part per write).
  Chrome reuses already-persisted Blob handles on the next put, so append does
  **not** rewrite earlier bytes. `readBlob` coalesces with `new Blob(parts)`.
- Ordinary `vfs.write({ blob })` clears `blobs` (whole-file replace).
- `storageQuotaShortfall(bytes)` lives on the VFS (was image-store-only).

### image-store migration

```
/Home/Library/Machines/<id>/
  image.json      # { url, size, chunkSize, name }
  disk.img        # one file via openWrite (resume = append + skip parts)
```

Legacy `seg-*.bin` trees are one-shot upgraded when complete; incomplete trees
are ignored and re-downloaded into `disk.img`.

---

## 3. Later phases (unchanged intent, new primitives)

| Phase | Work                                                                                    |
| ----- | --------------------------------------------------------------------------------------- |
| 2     | Machines VM records + snapshots → VFS (`vm.json` + `snapshot` file; wipe `yore-machines`) |
| 3     | Prefs hygiene gate (ban raw `localStorage` under `apps/`)                            |
| 4     | Ban app `indexedDB`; Wire partials → `openWrite`; Buzz → service hoist                  |
| 5     | Persistent disks — CBHD sparse overlay in `disks/hda`; `saveDisk` on VmHandle (v86 + QEMU). Whole-file replace is enough (no `writeAt` yet). |
| 6     | Optional: make ordinary `write({ blob: huge })` "Just Work" with the same internals     |

### Phase 2 layout (this change)

```
/Home/Library/Machines/vms/<vmId>/
  vm.json      # VmRecord
  snapshot     # optional RAM/device save-state Blob (whole-file replace)
```

Legacy `yore-machines` IndexedDB is deleted on first store access — no migrate.

### Target Machines layout

```
/Home/Library/Machines/
  <imageId>/image.json + disk.img
  vms/<vmId>/vm.json
  vms/<vmId>/disks/hda   # persistent overlay (single file)
  vms/<vmId>/snapshot    # RAM save-state (single file)
```

---

## 4. Non-goals

- OPFS as a second backing store (revisit only if IDB quota blocks real overlays).
- Sparse random `writeAt` in Phase 1 (sequential append is enough for downloads
  - whole-blob snapshot flush; overlays need a follow-up).
- Cross-version migration of old `yore-machines` snapshots (wipe on cutover).
