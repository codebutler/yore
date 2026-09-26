# Disc package system — on-demand remote content for apps

**Issue:** #288 · **Date:** 2026-06-23 · **Status:** design approved, ready for plan

## Problem

Heavy payloads currently ship in-repo and into the `gh-pages` deploy, so the
base load grows unbounded and every visitor carries content/engines they may
never open (Omnia's ~250 MB corpus once #284 lands; `vendor/linux-wasm` is
~405 MB today; DOOM/ScummVM/TIC-80 wasm). We want apps to pull heavy content
**on demand** from a host we control, persist it locally, and work offline
afterward — without bloating the base app.

## Hard constraint

The page runs under COEP `require-corp` (for `SharedArrayBuffer`). Any
cross-origin subresource is blocked unless it carries
`Cross-Origin-Resource-Policy: cross-origin`. So the install source must be
same-origin or a host we control that stamps CORP — not GitHub Releases or an
arbitrary CDN.

## Approach

A package is a **CD-ROM disc image** (`.iso`). When an app needs its content,
the disc is fetched once from our CORP-enabled R2 host, persisted as an
ordinary userFS file, and mounted read-only into the VFS where it appears as a
mounted disc on the desktop. The app then reads its many small files through
the normal `vfs.readBlob` / `vfs.readURL` path — one HTTP fetch instead of
thousands of tiny requests. This is issue #288's option **C** (mountable discs)
built on option **B** (CORP host), chosen because it maximizes reuse: the ISO
parser/builder/mount path, the userFS write path, and the R2 Worker all already
exist.

### Why not the alternatives
- **App reads parsed ISO directly (no mount):** loses `vfs.readURL`'s
  object-URL lifecycle management and the uniform "it's just a file" model;
  the app would re-implement path lookup and blob-URL handling.
- **Custom pack format instead of ISO:** tighter for tiny files but a whole new
  backend + builder + tests; ISO reuse is free and keeps the CD metaphor.
- **Same-origin-in-deploy packages:** no CORP issue but does not shrink the
  repo/deploy — only saves boot cost. The point is to get heavy bytes out of
  the deploy.

## Decisions (locked)

- Packages are `.iso` disc images.
- Stored as ordinary userFS files at `/Home/Library/Discs/<isoName>.iso`
  (the only writable VFS region is `/Home`; visible/manageable in Filer).
- Mounted read-only at `/Discs/<Volume Name>` — appears as a disc on the
  desktop (`px-cd`), ejectable.
- **On-demand install at app launch** via `ensureDisc(pkgId)`; a retro
  InstallShield/dial-up-style **Setup wizard** shows download progress. No
  separate catalog/Setup-browser app.
- **In-repo manifest** (`sdk/system/packages/internal/registry.ts`) — type-checked catalog.
- Hosted on the **existing R2 bucket via `infra/preview-worker`** (new
  `packages/<id>/<version>.iso` route, CORP headers it already stamps).
- ISOs are **reproducible**: a deterministic `scripts/build-<pkg>-iso.mjs` per
  package regenerates a byte-identical `.iso`; its sha256 goes into the
  registry.
- **Eject** = unmount this session (bytes stay in Library, instantly
  re-insertable). **Uninstall** = delete the `.iso` file in Filer (reclaims
  space; next `ensureDisc` re-downloads). **No auto-remount** on boot — discs
  mount only when an app re-inserts them on demand.
- **First package = a small sample/demo disc** to prove the pipeline. Real
  migrations (Omnia after #284, engines) are follow-up PRs, out of scope here.

## Architecture

Dependency direction: app → `sdk/system/packages.ts` → (registry, vfs,
iso-mount, fetch). Apps never touch `iso-mount.js` or the Worker directly;
`ensureDisc(pkgId)` is the only seam.

### New code (small)
- **`sdk/system/packages/internal/registry.ts`** — the catalog. Each entry:
  ```js
  { pkgId: 'sample', title: 'Sample Disc', isoName: 'sample.iso',
    url: 'https://<worker>/packages/sample/1.iso',
    bytes: 1234567, sha256: '…', version: 1, volumeName: 'Sample Disc' }
  ```
  Statically imported, type-checked under `checkJs`. `pkgId`s unique.
- **`sdk/system/packages.ts`** — core orchestration. `ensureDisc(pkgId)`:
  resolves the registry entry; if `/Home/Library/Discs/<isoName>` exists and
  its recorded version matches the registry, mounts and returns the
  `/Discs/<volume>` path; otherwise runs the installer (fetch → verify →
  write → mount). The pure orchestration (state transitions) is factored to
  accept injected `fetch` + storage/mount calls so it is unit-testable and
  imports cleanly headless. Keeps an in-flight `Map<pkgId, Promise>` so
  concurrent callers share one download/mount (same concurrency-safety lesson
  as `mountWindow`'s cache).
- **`apps/installer/`** — the Setup wizard app (`index.js` +
  `template.html` + `style.css`). Singleton, shadow-isolated yore-window. Retro
  progress bar + byte counter + Cancel; error and "Done" states. UI only;
  driven by `install.js`. Registered in `app-registry.js` and `app-mount.js`
  like any app.

### Reused / lightly extended
- **`sdk/system/files/internal/iso-mount.ts`** — add a `{ base }` option so package installs mount
  at `/Discs/<vol>` while user-double-clicked ISOs keep mounting at the
  computer root (default unchanged). `mountIso` already dedupes by source id
  and returns the existing path; `ejectIso` unchanged.
- **`sdk/system/files/internal/iso9660.ts`, `sdk/system/files/internal/backends/iso-fs.ts`** — unchanged (parser +
  Blob-slicing backend; `iso-fs` already accepts a raw Blob).
- **`sdk/system/files.ts`** — ISO persistence (`mkdir` + `write` under `/Home`) and
  uninstall (`remove`/`moveToTrash`) are ordinary userFS ops; no changes.
- **`infra/preview-worker`** — add a `packages/<id>/<version>.iso` route served
  with the CORP/COOP/COEP headers it already stamps. Same R2 bucket; objects
  uploaded out of band (build script output).
- **`sdk/system/files/internal/iso-builder.ts`** + new **`scripts/build-<pkg>-iso.mjs`** — pure,
  deterministic ISO regeneration (pattern: `scripts/build-sample-iso.mjs`).
  Prints the sha256 to paste into the registry.

## Data flow

**Install (first launch, disc absent):**
```
app: await ensureDisc('sample')
  install.js: entry = registry['sample']
  stat('/Home/Library/Discs/sample.iso') → missing
  → open Installer wizard (singleton), show progress
  → fetch(entry.url), stream reader, update bar from Content-Length/entry.bytes
  → verify sha256 over downloaded bytes
  → mkdir -p /Home/Library/Discs ; write('/Home/Library/Discs/sample.iso', {kind:'file', blob})
  → mountIso(entry, { base: '/Discs' }) → '/Discs/Sample Disc'
  → wizard "Done", auto-close
  → resolves '/Discs/Sample Disc'
app reads via vfs.readBlob('/Discs/Sample Disc/...') / readURL(...)
```

**Re-insert (later launch, already installed):**
```
await ensureDisc('sample')
  stat → present, version matches
  → mountIso(entry, { base: '/Discs' })   (no fetch, no wizard; offline-OK)
  → resolves '/Discs/Sample Disc'
```

**Already mounted this session:** `mountIso` returns the existing path —
`ensureDisc` is idempotent and cheap.

**Eject:** `ejectIso('/Discs/Sample Disc')` → unmount; `.iso` stays in Library.
**Uninstall:** delete `/Home/Library/Discs/sample.iso` (Filer) → reclaimed;
next `ensureDisc` re-downloads.

> Note: fetching from R2 is a plain HTTPS request — it does **not** use
> `ensureOnline()` (that gates the P2P/WebRTC dial-up state, a different
> system).

## Error handling

- **Offline / fetch fails / non-200:** wizard error state — "Couldn't reach the
  disc archive. [Retry] [Cancel]". Cancel → `ensureDisc` rejects; the calling
  app decides what to show. Nothing is written until a full, verified download.
- **Hash mismatch:** failed install (corrupt/tampered/wrong build) — discard,
  error, offer Retry. Never mount or persist unverified bytes.
- **Quota exceeded (`QuotaExceededError` on write):** "Not enough room to
  install (needs ~N MB)." Surfaced, never silently swallowed.
- **Cancel mid-download:** `AbortController` aborts the fetch, buffer discarded,
  wizard closes, `ensureDisc` rejects. Nothing persisted.
- **Update available (installed version < registry version):** **prompt** —
  "A newer version of <Title> is available (N MB). Update now? [Update] [Keep
  current]." Update overwrites the file in Library and remounts; Keep current
  mounts the existing ISO. Prompt (not auto) because payloads are large.
- **Concurrent `ensureDisc(pkgId)`:** shared in-flight promise → one download.
- **No half-files:** `write` happens only after full verification, so any file
  in `/Home/Library/Discs/` is always complete.

## Testing

**`bun test` (pure leaf logic, importable headless):**
- Registry: required fields present, `pkgId`s unique, URLs well-formed.
- `verify(bytes, sha256)` helper: pass / fail / short-buffer.
- Install state machine (injected `fetch` + storage/mount fakes): missing→fetch
  →verify→write→mount; cached→mount; mismatch→error; cancel→abort.
- Build script determinism: run `build-<pkg>-iso.mjs` twice → byte-identical
  ISO / identical sha256 (rides on existing `iso-builder.js` tests).

**Playwright (DOM/VFS/visual), sample disc served by `dev-server.py`:**
- E2E: harness calls `ensureDisc('sample')` → wizard appears → progress
  advances → disc mounts at `/Discs/Sample Disc` → read a file via
  `vfs.readBlob`. Screenshot the wizard.
- Re-insert: second `ensureDisc` with the file present → no wizard, instant
  mount.
- Eject removes from `/Discs`, file persists; Uninstall (delete `.iso`) → next
  `ensureDisc` re-downloads.
- Error path: registry URL → 404 → wizard error state + Retry.
- Screenshots committed under `.screenshots/<branch>/` with sidecar `.md`,
  surfaced via `SendUserFile`.

## Scope

In scope: the package layer (`registry.js`, `install.js`), the Setup wizard
app, the `iso-mount.js` `{ base }` option, the Worker `packages/` route, the
sample-disc build script, and tests.

Out of scope (follow-up PRs): migrating Omnia's corpus (after #284 lands),
migrating game/engine wasm, any "Disc Library" management app (Filer is the
management surface), remote/decoupled manifest (Option 4 — a forward-compatible
later migration), full-text search index shards (#287).
