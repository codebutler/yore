# Disc packages — on-demand heavy content (issue #288)

How an app pulls heavy content (a reference corpus, engine assets, large
data) on demand instead of shipping it in the base load. A package is a
**CD-ROM disc image** (`.iso`): fetched once from a host we control,
verified, persisted locally, and mounted read-only into the VFS. Offline
after install. Read this before adding a package or touching the installer.

## The seams apps use

```js
import { ensureDisc } from "../../sdk/system/packages.ts";
const mountPath = await ensureDisc("omnia"); // → "/Discs/Omnia Reference"
const text = await readBlob(`${mountPath}/some/file.txt`); // normal VFS reads
```

`ensureDisc(pkgId)` — install/mount **one** package:
- If the disc is already installed (its `.iso` is in the discs folder,
  `/Home/Library/packages/Discs/` on the VFS — `discsDir()`,
  `${appDataFolder("packages")}/Discs`, and its recorded `pkgVersion` matches the registry), it mounts and returns
  the `/Discs/<Volume Name>` path — instant, offline, no wizard.
- Otherwise it runs the **Setup wizard** (Choose Components → install → Finish):
  fetch → sha256-verify → write the `.iso` into the discs folder → mount
  at `/Discs/<Volume Name>`. The wizard **always** shows the Choose Components
  page, even for this lone disc — the single component is required, so it renders
  pre-checked and disabled (can't be unchecked); Next starts the download, Cancel
  backs out. On a stale version the disc shows as "Update available" and the
  wording switches Install→Update throughout (no separate Update/Keep screen).
- Rejects with `CancelError` if the user cancels.
- Concurrent calls for the same `pkgId` share one in-flight download (module
  `inflight` Map). Each browser transfer stages its own file. Setup
  rechecks the verified receipt under a per-package Web Lock when
  two storage requests overlap. The desktop itself has one active tab per origin.

For an ordinary browser ISO, Setup streams the response into a private OPFS
scratch file and hashes the arriving bytes in the same worker. Cancellation
stops the worker's fetch. After verification, tree-backed Home can take the
closed file handle and move the bytes into place. When the storage declines
before taking ownership, Setup publishes the verified Blob with Files.write.
That path may need quota for both copies. An update keeps the old mount until
publication commits. Setup supplies the digest it expects to replace. After
a lost acknowledgement it checks the attempt ID, version, size and digest
under the package lock. Older receipts without a digest use Files.write.
Startup removes abandoned scratch files while no download holds the directory
lock. Native installs, the Linux image, and browsers without the required
storage capabilities use the buffered download and verification path.

`ensureApp(appId)` — install/mount **all the discs an app declares** via its
`packages` manifest field (see "Manifest packages field" below). A single
required component delegates straight to `ensureDisc`, which shows its own
single-row Choose Components page (the Omnia path). Two-or-more components, or
any optional one, show a multi-row NSIS-style **Choose Components** checklist
first, then install each selected disc sequentially with one shared Finish. Returns a `{ pkgId → mountPath }` map; `CancelError` on
cancel. Its own `inflightApps` Map dedups concurrent calls per appId.
Iso-only: files-kind components (below) install via `ensurePackage` per
package, not through the checklist.

`ensurePackage(pkgId)` — kind-dispatching seam: iso rows delegate to
`ensureDisc`; **"files"-kind rows** (see the section below) run the per-file
installer and resolve to nothing — after it resolves, the consumer's own
loader finds every artifact already present. Butler calls this per model.

## "files" packages — upstream multi-file, Cache API-backed (Butler's LLM models)

A second package kind for content we deliberately do NOT mirror: a
**manifest of individual files fetched straight from their upstream host**
(Butler: the `mlc-ai/*` Hugging Face repos + the binary-mlc-llm-libs wasm
host — both send CORS + are loadable under COEP), each sha256-verified, and
stored in the **browser Cache API**, not the VFS.

- **Why the Cache API:** WebLLM's loader always reads through its own
  Cache API scopes (`webllm/model|wasm|config`, cache-first) and copies any
  network fetch into them — a VFS copy would permanently double multi-GB
  weights. The installer populates WebLLM's own scopes keyed by the EXACT
  URLs it requests at runtime, so a post-install model load is 100% cache
  hits, fully offline. A pre-package cache (same keys, no receipt) is
  adopted silently — no re-download for users who loaded a model before
  the package system existed.
- **Registry row:** `kind: "files"` + a lazy `manifest` thunk to a GENERATED
  module under `sdk/system/packages/internal/manifests/` (no isoName/url/sha256/volumeName).
  Regenerate manifests with `node scripts/build-butler-model-manifests.mjs`
  (pins each HF file to a commit + records per-file sha256; extracts the
  model_lib wasm URL from the vendored web-llm bundle so the cache key can't
  desync); re-check the row's `bytes` (= manifest totalBytes, test-enforced)
  and bump `version` when upstream content changes. Re-vendoring web-llm
  changes the model_lib version → regenerate the manifests.
- **Install state** = a receipt (installed version) in the pc-owned
  `pc/package-receipts` cache scope + every manifest key present.
  `filesStatus` / `removeFiles` live in `sdk/system/packages/internal/files-install.ts`
  (pure, bun-tested; the real Cache API store is `file-store.js`); the
  Add/Remove panel uses them for status + Remove (no eject/trash here).
- **Kept in a folder instead** (`keptIn: "folder"`): the GGUF models
  (`butler-gguf-*`) of Yore on Linux, where the files are read by another
  program (llama.cpp's server). The store is a host seam
  (`bindPackageFileStore`), and `isForStore` hides from each host the packages
  that are not for its kind of store. The folder's store
  (`shell/platforms/linux-app/package-folder.ts`) streams to a `.part` file, goes
  on where a download stopped, and gives a file its name only once size and
  sha256 are right. Their manifests come from the `GGUF` table of the same
  script (`node scripts/build-butler-model-manifests.mjs butler-gguf-qwen3-0.6b`).
- **No R2, no workflow, no wrangler** — nothing to upload. The trade-off:
  availability rides on the upstream host, and CI can't prove the production
  URLs — smoke-test a real first install on a deploy/preview when touching
  this path (`scripts/e2e/butler-model-install.mjs` drives the full flow).

Apps never import `iso-mount.js` or the Worker directly — `ensureDisc` /
`ensureApp` are the seams. (The Add/Remove control panel is the one exception
that calls `ejectBySourceId` + `moveToTrash` directly, to uninstall.) After a
seam resolves, read content through the normal `vfs.readBlob` / `vfs.readURL` —
the `.iso` is a real mounted volume, so one HTTP fetch backs thousands of
small-file reads.

## Manifest packages field + Add/Remove control panel

An app declares the discs it needs in its manifest so the system can group and
offer them:

```js
// apps/<id>/manifest.ts
packages: ["omnia"]                                   // one required disc, or
packages: [{ id: "omnia" }, { id: "omnia-extras", optional: true }]
```

A bare string is a **required** component; `{ id, optional: true }` is a
selectable optional one. An entry may also say how the Setup wizard's
component tree shows it: `label` (the row's text; the registry title by
default), `group` (the folder it sits in; none = top level) and
`description` (the description box). Read it with `appPackages(appId)`
(normalizes to `{ id, optional, … }[]`, manifest order); reverse lookup is
`ownerOfPackage(pkgId)` — both in `sdk/system/apps.ts`.

**The component tree.** `installAppCore` shows the app itself first (greyed,
checked), then its packages in manifest order, each group gathered where
its first member sits (`apps/installer/components.ts`, the pure model).
Required and installed rows start checked (installed-current ones greyed:
removing is the control panel's), a group's box is partly checked when some
members are, a package with nothing published is greyed ("Not published
yet") and never installed, and Space required sums the checked rows that
download. When the app that owns a disc **groups** its packages (Atlas),
`ensureDisc` of that disc, when it needs a fetch, opens the owner's whole
tree with the disc preselected and answers its path (CancelError when the
user unchecked it); a current disc still mounts at once, and an owner with
no groups (Omnia) keeps the single-disc page. Add/Remove Programs installs
through `ensureDisc`, so it gets the same tree.

The field drives two things: the `ensureApp` Choose
Components page, and the **Add/Remove Programs** control panel
(`apps/settings-packages/`, in `/System/Settings`), which lists every
catalog package with its owning app / size / version / status and offers
Install / Update / Remove. Remove = `ejectBySourceId(rec.id)` then
`moveToTrash` of the `.iso` (same effect as deleting it in Filer), plus any
paths the row lists in `removeAlso` (#401 — linux's channel sidecar). If the
owning app is currently running (process or service roster), Remove first
offers "Shut Down & Remove" and quits the app via `quitApp` (#401).

## Where things live

- **Catalog:** `sdk/system/packages/internal/registry.ts` — in-repo, type-checked. One entry
  per package: `{ pkgId, title, isoName, url, bytes, sha256, version, volumeName }`,
  plus optional `channel: true`.
- **Channel resolver:** `sdk/system/packages/internal/channel.ts` — `resolvePackageEntry(pkgId)`.
  For a `channel: true` package (`omnia`, `omnia-images`) it overlays the LIVE
  `{version, image:{url,bytes,sha256}}` from `packages/<id>/latest.json` on R2
  (served no-cache) onto the static row; non-channel rows pass through. Fallback
  chain: online → installed disc (offline) → static row (no pointer yet). With
  nothing installed, only a real 404 for `latest.json` says what is published
  (an empty seed is then `unpublished`, "Not published yet"); any other
  failure — offline, a non-404 status, a malformed pointer — marks the row
  `unreachable` ("Can't reach the package host"), and `PackageInfo.published`
  is `null`. The Worker's `/packages` 404 carries `Access-Control-Allow-Origin`
  so the page can read it; a Worker without that header makes every missing
  pointer read as unreachable. The
  install seams (`ensureDisc`/`ensureApp`/`ensurePackageBlob`) and the Add/Remove
  panel resolve through it. This is the generic form of `linux-channel.js` (#297)
  — a republish is pure R2 writes (versioned `.iso` + overwrite `latest.json`),
  with NO commit-back to `registry.js` and NO redeploy (the old commit-back lost
  a push race to `main` mid-build).
- **Orchestrator:** `sdk/system/packages/internal/install.ts` — pure, bun-tested state machine
  (injected deps): `runInstall` (the fetch→verify→write→mount loop, no
  Welcome/Finish chrome), `installCore` (one package, full wizard),
  `planComponents` (classify each disc missing/current/stale) + `installAppCore`
  (multi-package Choose Components flow). Real-dep wiring: `ensureDisc` /
  `ensureApp`. Plus `downloadStream` + `CancelError`.
- **Catalog helpers:** `appPackages(appId)` / `ownerOfPackage(pkgId)` in
  `sdk/system/apps.ts` resolve the manifest `packages` field.
- **Control panel:** `apps/settings-packages/` — Add/Remove Programs
  (`/System/Settings`), a view over the public `sdk/system/packages.ts`
  (`packages()`/`install`/`remove`, which Wren's `Packages` also is);
  Install/Update via the wizard, Remove via eject+trash in
  `packages/internal/manage.ts`.
- **Verify:** `sdk/system/packages/internal/verify.ts` — `sha256Hex` / `verifyBytes` (pure).
- **Wizard UI:** `apps/installer/` — NSIS-style multi-page Setup window
  (Welcome/Finish banner pages + Choose Components & segmented progress interior
  pages). It is a **passive view**: `installCore`/`installAppCore` drive it via
  the `installerUI()` controller (`chooseComponents`/`begin`/`progress`/`fail`/
  `finish`/`close`). `begin()` shows Welcome and *awaits Next*
  (skipped after `chooseComponents` latches `welcomed`); `finish()` shows Finish
  and *awaits Finish*; `chooseComponents()` shows the checklist and *awaits
  Next* — so the install gates on the user's clicks. `begin`/`finish` take an
  `isUpdate` flag that switches all wording Install→Update. An update reuses the
  same Welcome→progress→Finish flow as a fresh install (update copy via the
  `isUpdate` flag) — there is no separate Update/Keep confirmation screen.
- **Stored discs:** `<discsDir()>/<isoName>` — the discs folder is the
  packages service's data folder's `Discs` (`${appDataFolder("packages")}/Discs`,
  `/Home/Library/packages/Discs/` on the VFS), asked of the bound filesystem by
  `discsDir()`/`discPath(name)` in `sdk/system/packages/internal/discs.ts`.
  Ordinary userFS `file` records (`kind:'disc'`, `versioning:false`). All of
  `/Home/Library` is user-owned (`user-write-policy.ts` protects only the
  Trash), so the user can **delete the `.iso` in Filer to uninstall**. A row's
  `removeAlso` lists file names in the discs folder, not paths.
- **Mounts:** `/Discs/<Volume Name>` — via `mountIso(entry, { base: "/Discs" })`
  (`sdk/system/files/internal/iso-mount.ts`). Session-scoped: **no auto-remount on boot** — a disc
  re-mounts only when an app calls `ensureDisc` again (instant, from the stored
  `.iso`). Eject = `ejectIso(path)` (unmount, bytes stay). `ejectBySourceId(id)`
  drops a stale mount before re-installing an updated disc.

## The hard hosting constraint (shapes everything)

The page runs under COEP `require-corp`. To **read** package bytes with a
cross-origin `fetch()` the response needs BOTH:
- `Cross-Origin-Resource-Policy: cross-origin` (loadable under require-corp), and
- `Access-Control-Allow-Origin` (CORS — so `fetch()` can read the body).

CORP alone is **not** enough (a no-cors fetch returns an opaque body). So the
install source must be same-origin or a host we control that sets both. It
**cannot** be GitHub Releases / an arbitrary CDN — same reason CDNs are banned
project-wide.

**Host:** the existing preview Worker over R2. `infra/preview-worker/src/index.js`
serves `GET /packages/<id>/<version>.iso` (and the `/cachix/*` linux nix index
files) from the **`pc-packages`** bucket with CORP + `Access-Control-Allow-Origin: *`
+ immutable cache. ISOs are versioned in the path so the immutable cache is safe.
The public URL host stays `pc-previews.<sub>.workers.dev` (one Worker, two
bindings) — only the backing bucket differs per route.

### The two R2 buckets (account `ec6b5e4b…`, both fronted by the one Worker)

| Bucket | Worker route → key | Holds | Written by |
|---|---|---|---|
| **`pc-previews`** | `/base/*`, `/pr-<N>/*` → `base/<path>`, `pr-<N>/<path>` | The site preview overlay: one shared `base/` mirror of `main` + per-PR diff layers. Thousands of small files, ~0.5 GB. | `preview-base-sync.yml` (base/), `pr-preview.yml` (pr-<N>/) |
| **`pc-packages`** | `/packages/*` → `<id>/<version>.iso`; `/cachix/<v>/{pkgs,paths}.nix` → `linux/<v>/nix-cache/…` | Disc-package ISOs, **flattened to the root** (`<id>/<version>.iso` + `<id>/latest.json`). A few big ISOs, ~12 GB. | the disc workflows (`omnia-disc.yml`, `atlas-*-disc.yml`) + the linux cross-repo channel |

Bindings in `wrangler.toml`: `PREVIEWS → pc-previews`, `PACKAGES → pc-packages`.
The disc `.iso`/`latest.json` keys carry **no `packages/` prefix** — the bucket is
already dedicated, so the `/packages/<id>/…` URL maps to the bucket key `<id>/…`.
(The heavy nars/narinfos are NOT in R2 at all — they proxy Cachix; only the tiny
`pkgs.nix`/`paths.nix` index files live in `pc-packages` under `linux/<v>/nix-cache/`.)

### TIGER source mirror (local and NAS; UChicago first, checked by Census)

The vintage Atlas builds read about 3,200 county archives per year. The
Census archive's FTP throttles and its edge caches a "Request Rejected" page
(HTTP 200) for hours, so the archives are mirrored once to disk and local
builds read the mirror:

- **Where:** `~/Library/Caches/pc/tiger-sources` for 1992, 2000 and 2006, and
  the NAS, `/Volumes/mediaz/Data/GIS/tiger-sources` (`NAS_MIRROR` in
  `scripts/atlas/tiger/sources.ts`), for 1999, 2002, 2003 and 2005 SE and
  the shapefile years 2007–2025 (per county EDGES, FEATNAMES, ADDR and
  FACES, per state PLACE and COUSUB, and the national COUNTY file, or each
  state's own where a year has none: 2007, which also files COUSUB per
  county; every path from the listings, `shp-paths.ts`). Measured
  nationally for 2010 and 2020, 12,675 files a year: 2010 is 25.49 GB, EDGES
  11.61 and FACES 11.53, FEATNAMES 1.29, ADDR 0.60, the state and national
  files 0.46; 2020 is 24.27 GB, EDGES 11.31, FACES 10.74, FEATNAMES 1.15,
  ADDR 0.56, the rest 0.51; all from UChicago, each year's 10 Census oracle
  samples matched. The other 17 years are mirrored for Connecticut only so
  far (35–39 files a year); UChicago has no 2025, which comes from Census
  one request at a time. Under
  either root: `<year>/<path as on the Census archive>`
  (`2006/tiger2006se/CT/TGR09007.ZIP`) plus `<year>/manifest.json` — every
  file's `path`, `bytes`, `sha256`, `source` (`uchicago`, `census` or
  `wayback`), `url`, Wayback `capture` timestamp, `fetched` date and, once
  Census agreed, `censusChecked` (with `censusMatch: "members"` and Census's
  zip `censusSha256` when it agreed by data members, below); and the
  year's `oracle` record. Persistent
  (not `$TMPDIR`); writing there needs an unsandboxed shell. A root under
  `/Volumes/<v>/` is refused before anything is written when the volume is
  not mounted.
- **Filling it:** `bun scripts/atlas/tiger/mirror.mjs --year <Y> [--states …]
  [--from uchicago|census] [--oracle] [--seed <a build's --cache dir>]`.
  UChicago first (`--from uchicago`, the default): the UChicago Data Mirror's
  R2 copy of the Census archive, at most 4 requests at a time, its throttle
  body retried, HTML refused. A file UChicago fails after its retries comes
  from Census, then the newest valid Wayback Machine capture (`id_` raw
  bytes, at most two requests to archive.org at a time); the manifest records
  where each really came from. After 3 whole-file UChicago failures in a row
  the rest of the run goes straight to Census (logged once). Resumable:
  listed files are verified by sha256 and never fetched again;
  present-but-unlisted ones are checked and listed; only missing ones are
  fetched (at most `ATLAS_NET` connections).
- **The Census oracle:** after a run that fetched from UChicago (or with
  `--oracle`), a sample of the year's UChicago files (Middlesex CT first) is
  fetched from Census one at a time and compared by sha256 (a shapefile
  year's first sample is the EDGES file of the county holding Haddam). A
  match sets `censusChecked`; a difference is recorded in the manifest and
  prints STOP. **Shapefile zips are compared by their data members** when
  the whole zips differ: Census re-packaged every 2024 zip on 2025-06-27
  (new metadata XML), so UChicago's September 2024 zips differ from
  Census's while their `.dbf`, `.shp`, `.shx`, `.prj` and `.cpg` are
  byte-identical. The oracle then hashes those members on both sides
  (`uchicago.ts` `sameDataMembers`, `archive.mjs` `zipDataMembers`): the
  same names with the same sha256 (and a `.dbf` among them) agree, recorded
  as `censusMatch: "members"`; a member that differs or is on one side only
  is a STOP. The mirror compares its own copy; `build-oracle.mjs` fetches
  the UChicago copy again and requires the bytes the build listed. RT
  years compare whole zips only. Measured on CT 2024: all 10 samples agree
  by members, and builds from the UChicago mirror, the Census mirror and
  `--source uchicago` are identical. The local mirror's own check of a
  listed file (`checkAgainst`) stays whole-file.
  Exit codes: 0 ok; 1 a recorded mismatch (every run, until a human looks)
  or an unmounted root; 3 samples Census never served (unchecked, not
  different).
- **A short state fails.** Every state's county listing (UChicago, Census or
  the manifest; the mirror and the build alike) must be exactly the
  release's county set (`scripts/atlas/tiger/expected-counties.ts`: the
  2002–2006 set, plus and minus each release's dated county changes, each
  with its reason). An empty or short state, or an unexpected county, fails
  the run naming the year, state and counties. A county whose archive is
  simply missing from every source is not a county change: it goes in
  `ARCHIVE_GAPS` (owner's ruling only, with its reason), the guard lets
  exactly those counties be missing, the build records them in
  `<iso>.json` `counts.archiveGaps`, and the edition's catalog note says
  so. The one today: 1999 Nebraska 31137–31185 (listed in the release's
  counts31.txt, on neither Census, UChicago nor Wayback); 1999 ships
  without western Nebraska rather than borrow another year. File names match
  in any case (2002's AR/LA/OK/TX are `TGR<ssccc>.ZIP`).
- **Reading it:** `build-tiger-edition.mjs --mirror <root>` (the same as
  `--source dir:<root>`) lists counties from the manifest and fails on a
  missing file or one whose bytes or sha256 differ. It refuses a year with a
  recorded Census mismatch, or with UChicago files none of which Census has
  checked (`oracleRefusal`). `--source census` (the build's default) reads
  the Census archive directly; `--source uchicago` (the vintage workflow's
  default, `source: uchicago`) reads the UChicago R2 copy first, with no
  oracle during the build: a state listing it fails comes from Census, a
  file from Census then the Wayback Machine, with the same breaker as the
  mirror, and `<iso>.json`'s `sources` counts where each file came from. It
  also writes `<iso>.sources.json` (every archive read, with its sha256);
  `tiger/build-oracle.mjs` runs the mirror's Census oracle over it, and the
  workflow runs that before any upload when `publish` is set (exit 1 on a
  disagreement or when no sample was checked). A shapefile year reads its
  listings and files the same way; a year whose row has `uchicago: false`
  (2025) refuses `--source uchicago`.
- **A build replaces its output.** xorriso appends a session to an ISO
  already at its output path (the files read the same; the size and sha256
  change), so `build-tiger-edition.mjs` writes `<out>.part` and renames it
  (`scripts/atlas/tiger/iso-out.mjs`), and clears a stale `<out>.json` and
  `<out>.sources.json` once it starts writing. Before that, a stale output
  path made matching pins look broken.
- **Planned follow-up:** the same layout in a private R2 bucket (not bound to
  the preview Worker — `pc-packages` is served publicly) so CI builds read a
  checked mirror.

## Adding a new package

1. **Build a deterministic `.iso`.** Write `scripts/build-<pkg>-iso-package.mjs`
   using `buildIso` from `scripts/lib/iso-builder.ts` (a thin deterministic wrapper
   around the `xorriso` CLI — issue #293; requires `apt-get install xorriso`
   locally and in CI; pattern: `scripts/build-sample-iso-package.mjs`). Add a
   determinism test (build twice → identical sha256). Run it; it prints the byte
   length + sha256.
2. **Add the registry entry** in `sdk/system/packages/internal/registry.ts` with the printed
   `bytes` + `sha256`, a `version` (start at 1), and the host `url`
   (`https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso`).
3. **Upload to R2** — `--remote` is MANDATORY (without it wrangler 4.x writes to
   the local simulator, and the live URL 404s):
   ```sh
   bunx wrangler r2 object put pc-packages/<id>/<version>.iso \
     --file <path-to-iso> --content-type application/x-iso9660-image --remote
   ```
   Verify: `curl -I https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso`
   → expect `200`, `application/x-iso9660-image`, `access-control-allow-origin: *`,
   `cross-origin-resource-policy: cross-origin`.
4. **Have the app call `ensureDisc("<id>")`** where it needs the content.

**Republishing a rebuilt disc:**
- **Channel package** (`omnia`/`omnia-images`): build → upload the new
  `pc-packages/<id>/<version>.iso` → overwrite `pc-packages/<id>/latest.json`
  (`{version, image:{url,bytes,sha256}}`). All R2 writes — no repo commit, no
  redeploy. The "Rebuild Omnia disc" workflow does this automatically (version
  auto-bumps from the live `latest.json`). Installed clients see "Update
  Available" on next `ensureDisc` once `latest.json` flips.
- **Atlas discs** (`atlas-data`, `atlas-1992` … `atlas-2025`): channel packages
  too, but their workflows (`atlas-data-disc.yml`, `atlas-vintage-disc.yml`) are
  `workflow_dispatch` only — no merge to `main` republishes them. The vintage
  workflow also needs `publish=true` to upload (default `false` builds and
  reports sizes only); it has no GDAL (our own TIGER reader). Its `year`
  input is any edition year (1992 … 2006, 2007 … 2025) or `all` (every
  year, one at a time). The year's source and `ATLAS_POOL` come from
  `scripts/atlas/tiger/vintage-params.ts`: 2025 reads Census whatever the
  `source` input says, and shapefile years run at `ATLAS_POOL` 4 (below,
  "TIGER build memory"). An oversize disc fails the build step and its
  `<iso>.json` is still reported. The build needs no tippecanoe; it records
  xorriso's version in `<iso>.json` (`tools`). Publishing a
  rebuilt Atlas disc changes every user's install, so it needs Eric's explicit
  go-ahead at the time. Build locally (`bun scripts/build-atlas-data-iso.mjs
  --source <dir> --out test-fixtures/atlas-data.iso`) to test it first.
- **Atlas History** (`atlas-history`): a channel package published by
  `atlas-history-disc.yml` (`workflow_dispatch` only; `publish=true`
  uploads `<version>.iso` and flips `latest.json`). The job fetches its 12
  sources fresh (`scripts/atlas/history/fetch.mjs`: NBER only through
  Wayback `id_` captures, never data.nber.org) and builds deterministically
  (`build-history-disc.mjs --mirror`, ~18 s, ~17.8 MB); the step summary
  carries the size, sha256 and build report. A publish needs Eric's
  go-ahead at the time, like the other Atlas discs.
- **TIGER disc layouts** (`atlas-1992`/`2000`/`2006`, built by
  `scripts/atlas/build-tiger-edition.mjs` — no GDAL; our own record reader
  in `scripts/atlas/tiger/`, then `xorriso`). Every published edition is in
  the one `street` layout. The legacy `pmtiles` layout (tippecanoe drawing
  tiles, local.bin, graph-geom.bin, v1 address shards) was retired in Phase
  5 of the spec: the app reads no such disc. An installed one whose
  meta.json says `format: "pmtiles"`, or says no `format`, is stale
  (`isRetiredDisc` in `apps/atlas/editions.ts`): Layers offers its update
  and loading it says the disc is out of date.
  - **`street` (`blog/2026-11-18-atlas-fits-on-a-cd.md`, `blog/2026-11-22-atlas-retires-pmtiles.md`)**
    — the compact "CD-size" layout, no tippecanoe: `/meta.json` (gzip JSON,
    `format: "street"`, `routing: 1`, `datum: "NAD83"`, `tiger: {year,
    tileDeg, bucketDeg, q, streets, graph, lines, places, highways, address,
    states, classes}`), `/streets.bin` (every road chain by 0.05° home tile,
    names per 0.5° bucket; the map draws from it in a street worker and the
    router reads its tiles), `/routing/graph.bin` v3 (`ATG3`),
    `/routing/lines.bin` (the graph's lines at two levels, for z4–9),
    `/address/<ss>.bin` v3 (`ATA3`), `/places.json.gz` (towns, counties,
    ZIPs and the RT7 landmarks) and `/find/highways.json.gz`. Measured: the
    CT 1992 street ISO is **3.9 MB** against 21.8 MB for the retired
    pmtiles one (`test-fixtures/atlas-1992-ct-street.iso`). The
    target is a **650 MiB CD for every year**; the national builds that
    decide it (and 2006's levers) are Phase 4 of the spec.
  - **Shapefile years (2007–2025; `scripts/atlas/tiger/shp-years.ts`)** —
    the same `street` layout, built from TIGER/Line Shapefiles by
    `county-shp.ts`: per county EDGES (`.shp` + `.dbf`; a road is
    `ROADFLG = Y`), FEATNAMES, ADDR, and FACES's `.dbf` only (each side's
    state, county, place and county subdivision), with names from the
    per-state PLACE and COUSUB files and the national COUNTY file.
    `meta.tiger.codes = "mtfcc"`, and `<iso>.json` counts `byMtfcc`. A year
    builds only with a `SHP_YEARS` row (tree, prefix, field names, TNID,
    `uchicago`, the fixture county `haddam`, `dpMeters`): 2007 FE is a
    nested tree with the `fe_2007` prefix and no TNID; 2008 and 2009 are
    nested; 2010 suffixes its geography fields; 2011–2025 are 2020's shape.
    From 2022 Connecticut's county equivalents are its nine planning
    regions (09110–09190), and the 2022–2025 catalog cards say so. Roads
    class by the MTFCC table (`apps/atlas/tiger/classes.ts`): S1810 (Winter
    Trail, documented from 2022) is drawn, not routed. No landmarks (no
    layer the build reads has them) and no ferries (L4165 is not a road).
    The reader welds road ends that a two-point boundary edge under 2 m is
    the only link between (`weldBoundaryStubs`, counted as
    `boundary-stub-weld`): 2008 files about 850 such splits in Connecticut,
    and they cut I-95 into pieces. Every one of the 17 other years builds
    for Connecticut with the oracle-iso check passing; their national builds
    have not run. Measured nationally on 2026-11-20 (from the NAS mirror,
    M1 Pro host):

    | Year | DP | ISO bytes | streets | names | address | graph + lines | Ships |
    |---|---|---|---|---|---|---|---|
    | 2010 | 4 m | 707,330,048 | 407.9 MB | 87.2 MB | 257.0 MB | 38.7 MB | over the CD |
    | 2010 | 8 m | 666,173,440 | 366.7 MB | 87.2 MB | 257.0 MB | 38.7 MB | **yes** (`dpMeters: 8`) |
    | 2020 | 4 m | 680,394,752 | 394.9 MB | 86.3 MB | 244.7 MB | 37.0 MB | **yes**, 1,179,648 bytes under |

    `streets` includes `names`. DP acts on geometry only: 8 m took 41 MB off
    2010. 2020 fits at 4 m with almost no room, so any change that grows
    its parts must be checked against the CD gate. Before the national
    builds, a survey read every county of both years for every condition
    the strict reader fails on. It found four that Connecticut never
    showed, and each is now read and counted in `counts.quirks` rather
    than failing the build: a `.prj` with TIGER_PRJ's numbers written
    another way (`prj-number-format`, 2 counties in 2010), road edges off
    the microdegree grid (`off-grid-edge`, rounded: 846 in 2010, 37 in 2020),
    blank TFIDL/TFIDR on road edges (`side-without-face`: 1,067 sides in
    2010, 372 in 2020) and a TLID filed twice (`duplicate-tlid`, both rows
    left out: one in 2010). 2020 also has 9 S1810 edges (Alaska), left out
    as unknown when it was measured; S1810 is now drawn, so a 2020 rebuild
    draws them and its size above is no longer current (unmeasured; it had
    1,179,648 bytes to spare). ADDR rows on edges that
    are not roads (`addr-off-road`) number 95,246 in 2010 and 59,681 in 2020.
    A county pass reads the mirror in about 56–67 minutes, the street data
    takes 22–30 more.

    **The CD gate and the DP ladder.** Every street build exits 1 over
    650 MiB (681,574,400 bytes, `CD_BYTES`), leaving its `<iso>.json` (the
    measurement) and no ISO; `--allow-oversize` keeps it for measuring
    only, never to publish. A shapefile year's one size lever is the
    Douglas-Peucker tolerance (`dp-ladder.ts`): 4 m, then 8 m, then stop
    and report the part sizes to the owner. The chosen rung is the row's
    `dpMeters` (2010: 8 m) and goes in `<iso>.json` as `levers`.

    **The national driver** is `bun scripts/atlas/tiger/shp-national.mjs
    --out <dir> [--years all|2007,…] [--states all|09,…] [--mirror <root>]
    [--steps mirror,survey,build] [--redo]`. Per year it mirrors (the row's
    defaults; exit 1 or 3 stops the year), surveys, then builds
    `atlas-<y>-dp4.iso` and, if that is over the CD, `atlas-<y>-dp8.iso`;
    a year over at 8 m is reported unshippable. Outcomes are kept in
    `<out>/shp-national.json` so a rerun skips what succeeded, logs go in
    `<out>/logs/`, one year's failure never stops the next, and it prints
    the `dpMeters` edit for any year that shipped at another rung than its
    row's. **The survey** (`bun scripts/atlas/tiger/survey-shp.ts --year
    <y> --mirror <root> --out <report.json> [--states …]`) reads every
    county of a year from the mirror and counts each condition the strict
    reader fails on or counts, then runs the real `assembleShpCounty`; exit
    1 when any county throws, which would end a national build after an
    hour. It needs a mirror, so it is the driver's local step; the
    workflow builds without it.

  A disc without `meta.routing` draws only. The build runs in bounded memory
  (0.5° buckets on disk, `scripts/atlas/tiger/buckets.ts`/`disc.ts`/
  `street-pass.ts`) and writes `<iso>.json` beside the ISO (size, sha256,
  each part's bytes, stats totals, peak RSS). The committed CT fixture is a
  statewide build: `test-fixtures/atlas-1992-ct-street.iso` (its pin
  `test-fixtures/tiger/pins/atlas-1992-ct-street.json`).
- **NHPN gap-year discs** (`atlas-1995`/`1997`/`1998`/`2004`, built by
  `scripts/atlas/build-nhpn-edition.mjs`, published by `atlas-nhpn-disc.yml`):
  the street layout, major roads only (no address shards, no towns: Find on
  them searches the built-in towns). Each year's NHPN member is one entry of
  an NTAD archive on `ntlrepository.blob.core.windows.net`, read with an HTTP
  range and pinned by sha256 (`scripts/atlas/nhpn/sources.ts`; mirror
  `<root>/nhpn/<year>/`). NHPN has no ramps, so a year routes only if its
  topology measurement passed (`scripts/atlas/nhpn/measure-years.mjs` →
  the committed `measurements.json`, which needs the TIGER 1999 mirror for
  CT's and WY's ramps); a routable year is layered with every shared node a
  junction (`junctions: "noded"`). National discs are 13–15 MB.
- **TIGER build memory (the lima runner's 4,500 MiB cap).** National
  **street** builds fit, every year measured: 2026-11-20 in `docker run
  --platform linux/arm64 --memory=4500m --memory-swap=4500m` (Debian trixie +
  Bun 1.4.2 + xorriso 1.5.6, `ATLAS_POOL` default 6, `--source uchicago`
  from a `--cache`; M1 Pro host), the cgroup's `anon` peak (sampled every
  2 s) was **2,889 MiB for 1992, 2,322 for 2000, 2,599 for 2006** (kernel
  peak RSS 3,124 / 2,538 / 2,622 MiB), no OOM kill, each ISO byte-identical
  to the one built before the fix. Single runs; expect a few hundred MiB of
  noise between runs of the same code. Before it,
  unlimited, the same builds peaked at 9,166 / 3,904 / 4,801 MiB: all in
  `buildGraphFrom`, which kept a string key and an array per node and an
  object and a `Uint8Array` per walk over 8.7M graph chains (1992). It is
  typed arrays now (nodes are the chain ends sorted by (lon, lat, layer),
  lines measured in one pass and written in a second), the `GraphSpool`'s
  columns grow in blocks and go when the graph is built, and the graph
  steps collect garbage between them. What remains is spread out: the
  county pass ~2.2–2.6 GB (six counties in flight at once), street pass 2
  ~2.6–2.7 GB, the graph ~2.0–3.1 GB, address shards ≤ 2 GB. **Measure in the container, not on macOS:** Bun on macOS never
  hands freed pages back (they stay resident or are compressed), so its RSS
  is a high-water mark of garbage (the 1992 build read 7.5 GB RSS and a
  13.6 GB footprint) while Linux returns them within a second or two.
  `ATLAS_MEM_DEBUG=1` (`scripts/atlas/tiger/mem-debug.ts`) prints an
  `[atlas-mem]` line per stage with RSS, the kernel's peak, the cgroup's
  `anon`, heap and typed-array memory, and each stage's worst county or
  bucket; `=2` adds the most numerous object types. The address shards
  stream their postings (`AddressShard3Builder`, `forEachLine` in
  `disc.ts`): before that, a national 2006 build was OOM-killed on
  California's 508 MB address NDJSON. Measure the cgroup's
  `anon` (`/sys/fs/cgroup/memory.stat`), not Bun's RSS, when a stage grows.
  **Shapefile years:** the national 2010 build at 8 m (the heaviest
  shapefile year so far) measured 2026-11-20 in the same container shape
  (Ubuntu noble + Bun 1.4.2 + xorriso 1.5.6, `ATLAS_POOL` 6, the NAS mirror
  bind-mounted read-only) exits 0 with the cgroup's `anon` peak at
  **3,942 MiB**, Bun's peak RSS 3,948 MB, and no OOM kill. `memory.peak`
  reached the 4,500 MiB limit through page cache (`max` 1,713 reclaim events),
  which is reclaimable. The peak is the county pass at Los Angeles (06037,
  414,344 chains; its EDGES `.dbf` is 136 MB), where the DBF and SHP are
  read whole with five other counties in flight. That leaves about 560 MiB from one run, against the few hundred MiB
  runs vary by, so it is thin: if a later year runs out, lower `ATLAS_POOL`
  before anything else. The container's disc matched the host build's parts
  except one locality point's 17th digit of longitude, so its `places` part
  was one byte smaller. Two host builds (4 m and 8 m) gave byte-identical
  `places`; `localityPoint` uses `Math.cos` and `Math.hypot`, which come from
  the platform's libm, so a Linux disc and a macOS disc can differ by that
  digit. **On the workflow** shapefile years run at `ATLAS_POOL` 4
  (`vintage-params.ts` `SHP_WORKFLOW_POOL`): four counties in flight leave
  the largest county's read as it is with three others beside it instead
  of five, against later years' larger counties and run-to-run variance.
  Pool 4 is not measured; the county pass may take up to half as long
  again (96 min at 6), well inside the job's 720 min. The heavy runner's
  container now has 8 GB (per the controller, 2026-11-20); the figures
  above are against the old 4,500 MiB cap.
  **Draw-only national editions (1980, 1994, 1997 Streets, #2551):**
  measured 2026-12-07 in `docker run --platform linux/arm64 --memory=4500m
  --memory-swap=4500m` (`ubuntu:24.04` + Bun 1.4.2 + xorriso 1.5.6,
  `ATLAS_MEM_DEBUG=1`, NAS sources mounted read-only):
  - **1980 (`build-dime-edition.mjs`):** `3,864 MiB` `anon` (`3,955 MB` kernel peak) reduced to **`1,458 MiB` `anon`** (`1,549 MB` kernel peak, `76,873,728` B) via 32-shard binary disk overview spool (`disc.ts` `OverviewSpool`) and copying `fileCode`/headers out of DIME text buffers (`copyStr`), restoring `ALL_STATES` in `dime-assemble.ts`.
  - **1994 (`build-tiger94-edition.mjs`):** OOM at California (`4,139 MiB` `anon`) reduced to **`1,552 MiB` `anon`** (`1,639 MB` kernel peak, `355,270,656` B) via streaming two-pass `GhpAssembler` (`tiger94/assemble.ts` `Int32Slab` + flat `PtHashTable` + 100k chain chunks, `postalTownsFromIndex` in `tiger94/ctyst.ts`) and overview spool.
  - **1997 Streets (`build-expedia-edition.mjs`):** OOM at `X0025` (`4,184 MiB` `anon`) reduced to **`1,632 MiB` `anon`** (`1,682 MB` kernel peak, `361,496,576` B) via on-demand `pread` of `GeoGemGrid`/`GeoTag`/`GeoObjGrid` and LRU-64 `rowsCache` (`expedia.ts`), scoping `CountyStates`/`readExpedia`, capping `streetWriter` global pending chains at `maxPending: 100_000` with virtual batch overview ranking (`setOverviewBatchRank`), and overview spool.
  All three container ISOs match their live published R2 images (`atlas-1980` v1, `atlas-1994` v3, `atlas-1997-streets` v2) in total bytes and SHA-256 across all 53 raw streams (`streets.bin`, `routing/lines.bin`, 51 `address/*.bin`), with the three `.gz` JSON payloads (`meta.json`, `places.json.gz`, `find/highways.json.gz`) byte-identical decompressed (differing only at gzip OS byte 9: Linux `0x03` vs macOS `0x13`).
- **Static package** (`sample`, in-repo fixtures): bump `version` + `sha256` in
  `registry.js`, upload the new versioned object, ship the registry change.

**A disc built outside CI** (its sources only on a local machine: the 1980
DIME files, the phone-directory dumps) is published without local R2
credentials: attach `<pkg>.iso` and its build report `<pkg>.iso.json` to a
prerelease tagged `disc-<pkg>` (`gh release create disc-<pkg> --prerelease
…`), then `gh workflow run publish-staged-disc.yml -f package=<pkg>`. The run
checks the ISO against the report's `bytes` and `sha256`, uploads it as the
next channel version and flips `latest.json`. Delete the release afterwards.

A staged package that is **more than one ISO** (a piece image read by range,
a seed bundle, a hints list: the Champagne app's `champagne-root`) uses the
same workflow in manifest mode. Attach every file plus `<pkg>.publish.json`
(the format and every check are in `scripts/publish-staged.mjs`):

```json
{ "pointer": "provided", "version": "1", "pointerAsset": "latest.json",
  "files": [
    { "name": "root.pieces", "key": "root.pieces", "bytes": 1945675598,
      "sha256": "…", "contentType": "application/octet-stream", "image": true },
    { "name": "seed.json", "key": "seed.json", "bytes": 19593498,
      "sha256": "…", "contentType": "application/json" } ] }
```

Each file goes to `<pkg>/<version>/<key>` with its Content-Type. The
pointer always goes last to `<pkg>/latest.json`, so a failed run never
flips it. `"provided"` uploads the package's own pointer byte for byte
(relative URLs, extra fields its resolver reads). Its `version` must
equal the manifest's, and the run refuses a version that is already live:
versioned objects are cached immutable for a year. `"standard"` takes the
live version + 1 and writes `{ version, image: { url, bytes, sha256 } }` for
the one file marked `image`. Before anything is uploaded, every file is
checked by length and sha256, and names, keys, versions and content types
are checked against narrow patterns. A release asset must be under
**2 GiB** (GitHub's limit), so a bigger file has to be split by its build. A
release without a manifest keeps the single-ISO mode unchanged. Both modes
run on the heavy runner, because a 2 GB package takes well past 15 minutes
down and up.

**Hosting is a separate step.** The preview Worker's `/packages` route
answers a `Range` request with the whole object (200), and production
(`yore.computer`) routes only `/packages/linux-debian/` to the bucket. So
a package read by byte range (`champagne-root`) also needs a Worker route
that serves it with 206, as `infra/production/package-route.js` does for
linux-debian.

## Deploy gotchas (learned the hard way)

- **`wrangler r2 object put` defaults to the LOCAL sim.** Always pass `--remote`.
  Run from the repo root so the relative `--file` path resolves.
- **`wrangler r2 object put` hard-caps at 300 MiB — it CANNOT upload a large
  disc.** The Omnia Images disc at full plate resolution is multi-GB, so the
  wrangler path (both local and in `omnia-disc.yml`) fails with "Wrangler only
  supports uploading files up to 300 MiB". Upload big `.iso`s via **rclone
  against R2's S3 endpoint** (multipart is automatic). It needs an R2 API token's
  **S3 access keys** (Access Key ID + Secret) — a *different* credential from the
  wrangler OAuth token / `CLOUDFLARE_API_TOKEN`, which has NO r2 scope and can't
  even mint temp S3 creds. Local: `rclone config create r2 s3 provider=Cloudflare
  access_key_id=… secret_access_key=… endpoint=https://<account>.r2.cloudflarestorage.com`
  then `rclone copyto <iso> r2:pc-packages/<id>/<v>.iso --header-upload
  "Content-Type: application/x-iso9660-image" --s3-chunk-size 64M`. CI: the
  `RCLONE_CONFIG_R2_*` env vars from `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`
  repo secrets. The tiny `latest.json` still goes via wrangler (well under 300 MiB).
- **A FIRST publish needs `rclone --no-check-dest` — otherwise it 403s.** `rclone
  copyto`/`copy` HEADs the destination key before uploading (its skip-if-identical
  check). R2 returns **403, not 404, for a HeadObject on a MISSING key** when the
  token lacks bucket-list permission, so the very first upload of a brand-new
  package (`pc-packages/<id>/1.iso` and its `latest.json`, both absent) dies with
  `operation error S3: HeadObject … StatusCode: 403 Forbidden` — while
  RE-publishes of an existing package HEAD 200 and upload fine (this is why omnia/
  linux/atlas never hit it but `machines-tools-discs.yml`'s first run did, #641).
  Add `--no-check-dest` to every `rclone copyto` (skip the dest stat, always
  upload — correct for an immutable versioned `.iso` and an overwrite pointer).
  `--s3-no-check-bucket` does NOT cover this — it skips the bucket HEAD, not the
  object HEAD.
- **The Worker must be deployed from a branch that has the `/packages` route.**
  Deploying from `main` (or a stale checkout) ships a Worker without the route,
  and every package URL 404s. Tell-tale: the 404 body is `"Not found\n"` (the
  generic layer-404) instead of `"Not found: <id>/<version>.iso\n"` (the flattened
  `pc-packages` key). Deploy with `cd infra/preview-worker && bunx wrangler deploy`.
- The Worker deploy is **separate** from the app deploy — merging to `main`
  publishes the site to gh-pages but does NOT deploy the Worker. The Worker is
  a strict superset of `main`'s (adds the `/packages` route only), so PR
  previews are unaffected while it's ahead.

## Testing

- **`bun test`** — pure leaf logic: registry shape, `verify`, `downloadStream`,
  the `installCore` state machine with injected fakes (fresh / cache-hit /
  update-keep / update-download / mismatch-cancel), and `planComponents` +
  `installAppCore` (fresh / deselect optional / all-current / stale-update /
  cancel). `install.js` must stay importable headless — `ensureDisc` /
  `ensureApp` dynamic-import the VFS/iso-mount/registry/app-registry deps so the
  module loads clean.
- **Playwright** — `scripts/e2e/disc-install.mjs` drives `installCore` against a
  **same-origin fixture** (`test-fixtures/sample-disc.iso`) with real VFS +
  mount + a fake UI: install → read → re-insert (no re-fetch) → eject → uninstall.
  `scripts/e2e/disc-wizard-shot.mjs` walks the real wizard UI and screenshots
  Welcome/progress/Finish.
- **CI never hits the live Worker** (it uses the same-origin/intercepted
  fixture), so green CI does NOT prove the production URL works — that requires
  the manual upload + Worker deploy above, verified with `curl -I`.

## Scope notes

The mechanism ships with a **sample disc** package as the proof. Real
migrations (Omnia's corpus, heavy game/engine wasm) are separate PRs that each
add a build script + registry entry + the `ensureDisc` call. "Setup" appears in
the Start menu (Tools); launched directly (not via `ensureDisc`) it shows a
benign idle state — a systemic "hidden app" menu filter is a possible follow-up.

## `linux` — special case: cross-repo channel package

`linux` is **NOT** built by `scripts/build-<pkg>-iso-package.mjs` + xorriso — it's
a **cross-repo channel** built in nix-wasm. But it IS a normal `channel: true`
`registry.js` row (PR #395): the Linux app declares `packages: ["linux"]` in its
manifest, so Add/Remove Programs lists it and `ownerOfPackage("linux")` resolves
like any other channel package — no special-casing in the control panel. Two
resolvers read the SAME `packages/linux/latest.json`: `channel.js` uses the
legacy-compatible top-level MMU entry for the registry row (discovery/install via
`ensureDisc`), while `linux-channel.js` selects `variants.mmu` or
`variants.nommu` for the boot path (the extra `minEngine` ABI guard +
`nixCacheBaseUrl` + the 3-member boot bundle). Each mode has its own installed
ISO and sidecar, so switching preserves both for offline use. Its
`version` is an image **content-hash string** (the in-repo discs use ints — `channel.js`
accepts both). What stays linux-specific:

- **Built in nix-wasm** (`nix build .#linux-image` and
  `nix build .#linux-image-nommu`), not in pc. Each image bundles
  the kernel (`vmlinux.wasm`), initramfs, and base wasm-system squashfs with a
  `manifest.json` stamped with `minEngine` (from nix-wasm `runtime/abi.js`
  `ENGINE_ABI`).
- **Boot resolution** goes through `sdk/system/packages/internal/linux-channel.ts`
  (`resolveLinuxChannel` / `ensureLinuxImage`) — it runs the ABI guard and reads
  `nixCacheBaseUrl` the generic registry row doesn't model. Installing from
  Add/Remove uses the generic `ensureDisc` path, which ALSO guards (#401):
  `channel.js` carries the channel's `minEngine` onto the resolved entry, and
  the linux row's generic `preflight` hook (run by `installCore` before any
  wizard/download) calls the shared `checkImageAbi` — so a mismatch fails at
  install time too, not just at first boot. The pointer is served
  `no-cache` so a republish is picked up without a pc deploy.
- **Republished** per the runbook in
  `vendor/linux-wasm/SOURCE.md` § "Republish the guest (end-to-end runbook)":
  build → upload under a new immutable `packages/linux/<v>/` → flip `latest.json`.
  A normal guest update (kernel/userspace/squashfs change) needs NO pc code change.

The generic xorriso flow ("Adding a new package" above) still applies to
`sample`, `omnia`, `omnia-images`, and any future standard disc package.

## `linux-debian` — unkernel Debian image

Dispatch `linux-debian-mirror.yml` with an unkernel release tag and the
repository that published it (`repo`: `pithings/unkernel`, upstream's
trixie image, or `codebutler/unkernel`, our fork's). The published image is
Debian sid, built by our fork with `KW_DEBIAN_SUITE=sid
guest/build.sh distro debian` (pins in `guest/distro/debian/pins.sh`) and
attached to a fork release with its `distros.json`. The default
run checks the release's Debian image against the vendored kernel ABI and
release hash, reads the installed package versions from the image's dpkg
status, and prints the output sizes. Publishing requires Eric's go-ahead
and `publish=true`.

In the `pc-packages` bucket, `linux-debian/<version>/debian.erofs` is the
unchanged image and `linux-debian/<version>/packages.txt` lists each
installed package and version. The version is the first 16 hex characters
of the image SHA-256. The workflow uploads both files before updating
`linux-debian/latest.json`, whose URLs are site-relative under
`/packages/linux-debian/<version>/`.

## `arch/` — pacman's repository, not a disc package

`arch/<architecture>/` in a bucket of its own, `yore-pacman` (it does not exist
yet), holds the Linux desktop's signed pacman packages and their database, served by
the production Worker (`/packages/arch/`) once it has the binding `PACMAN`: packages
immutable, `yore.db`/`yore.files` and their signatures `no-store`, uploaded last. It
is not in the catalog here. See docs/linux-desktop.md § Updates.

## `champagne-root` — Mac OS X 10.6.7, read in place in pieces

The system the Champagne app runs Snow Leopard programs on. A `remote-image`
row like `linux-debian` (`sdk/system/packages/internal/champagne-root.ts`):
nothing is installed up front. The vendored launcher (`vendor/champagne`, the
fork's `docs/browser-display.md`) reads one **piece image** with range
requests: the 4.76 GB root (`champagne --pack-root`) in 256 KiB zlib pieces
behind an offset table, 1.95 GB. Each piece is fetched when a program first
reads it and kept in the origin-private file system (`champagne-root-<version>`),
so a TextEdit launch downloads about 80 MB and later launches read locally.
Make Available Offline (`makeOffline`) runs the launcher with `prefetchOnly`
to fetch every piece; Remove deletes the piece caches (the user's overlay in
`/Home/Library/champagne/` stays).

- **Channel:** `/packages/champagne-root/latest.json` =
  `{ version, image: { url, bytes, sha256 }, seed, hints }`, URLs relative to it.
  `seed` is the warm overlay bundle (font and LaunchServices caches; without it
  a first launch spends about 100 s building them); `hints` lists the pieces the
  bundled programs read, prefetched in parallel before a launch.
- **Integrity:** each piece is a zlib stream whose Adler-32 the launcher checks
  as it inflates; the header and table are bounds-checked. The sha256 names the
  published file; nothing hashes the whole image on a client.
- **Serving needs ranges.** The production Worker routes `/packages/champagne-root/`
  through the range-capable `serveLinuxPackage` (`RANGE_PACKAGES` in
  `infra/production/package-route.js`). The preview Worker's `/packages/*` has no
  range support (it returns the whole object, gzipped), so it cannot serve this
  package.
- **Build:** `node scripts/build-champagne-root-package.mjs --fork <Champagne checkout>
  --image root.img --overlay <warm overlay> --hints hints.json --version N --out OUT`.
  Upload `OUT/N/root.pieces` with rclone (over wrangler's 300 MiB limit;
  `--no-check-dest`), then `seed.json` and `hints.json`, then `latest.json` last.
- **Local fixture:** put the build in `test-fixtures/champagne-root/` (git-ignored)
  and set `localStorage["yore.champagne.rootBase"] = "/test-fixtures/champagne-root/"`
  on a localhost page (the dev server serves ranges).
- **Publish log:** version 1 published 2026-12-06 to `pc-packages` by
  `publish-staged-disc.yml` (run 47601813367, files verified by length and
  sha256 before upload, `latest.json` last): `champagne-root/1/root.pieces`
  1,945,675,598 bytes, sha256
  `25f9f5db47ec8d9609d3bc6e7fed74c34f589ff26d0f675601311d2c591ca885`;
  `1/seed.json` 19,593,498 bytes (sha256 `0e67fb4f…`); `1/hints.json` 5,955
  bytes (sha256 `831c9981…`). The preview host serves them (200, CORS, CORP,
  no ranges); yore.computer serves them with ranges since #2679 deployed.
- **Verified on yore.computer** (2026-12-06, after #2679's deploy): `curl -I`
  on `latest.json` and the three `1/` objects gives 200, the expected lengths,
  `access-control-allow-origin: *`, `cross-origin-resource-policy:
  cross-origin`, `accept-ranges: bytes`, `immutable` on the versioned objects
  and `no-store` on the pointer. A range read of the header returns 206, and
  piece 1234 fetched by range (90,481 bytes) matches the local build's sha256
  and inflates to the image's own bytes. In Chrome 158 on an M1 Pro, against
  the real URL with an empty profile, TextEdit's first window took 33.3 s, with
  91.1 MB fetched in 310 requests (pieces, seed and hints); a warm relaunch
  took 14.4 s, with 0.2 MB fetched in 8 requests.
- **Version 2** published 2026-12-06 (run 47606581656): the pointer reuses v1's
  `1/root.pieces` (same image, so the piece cache, named after the image's
  sha256, carries over) with a new seed, `2/seed.json` 20,395,034 bytes
  (sha256 `114d3b3f0b27c23eb88b7eff35d3bc0305794fdf2650edd88f2a78a9b0b16e7a`),
  built by the fork's `tools/make-warm-overlay.sh` at `9e2aa72`, so its
  LaunchServices database is *seeded*; and hints measured with it,
  `2/hints.json` 5,949 bytes (sha256 `4c83a700…`). A launch from it reaches
  TextEdit's window about 25 % sooner than from v1's seed (fork harness,
  10.4/9.9 s vs 13.9/13.4 s). Known issue: the overlay a session saves loses
  that state, so later launches re-register LaunchServices (and, after a long
  session, rebuild the font database). Fixed in v3.
- **Version 3** published 2026-12-06 (run 47647242226), for engine `17d5975`
  and later. It reuses `1/root.pieces` with a new seed, `3/seed.json`
  20,391,904 bytes (sha256
  `b47ddc05a604c89715a8af960017ce4bf7ce98320350f52b13a960637d2234b3`), and
  hints, `3/hints.json` 6,172 bytes (sha256 `663b5841…`, 978 pieces measured
  in Chrome with TextEdit, Calculator and Stickies).
  - The fix: the fork's #26 honours `setuid`. The user's lsregister had run
    as root and opened a second LaunchServices session, whose seeder left
    the saved database unseeded.
  - The user's database now lives at
    `Library/Caches/com.apple.LaunchServices-025501.csstore`, so v2's seed
    (store at root's `/var/folders/zz/…`) misses it with the new engine, and
    v3's misses it with the old one. Ship the engine and v3 together.
  - Measured in Chrome against the v3 files: TextEdit's first window after a
    saved session (quitApp, ⌘Q, 10 minutes) is within 7 % of the seed path,
    with one lsregister per launch and the store sealed (0x1067).

