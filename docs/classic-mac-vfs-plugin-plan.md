# Classic Mac files in the host VFS — a plugin architecture plan

Goal: make classic Mac files first-class citizens of pc's own filesystem —
type/creator codes, resource forks, real Mac icons in Filer/Desktop/Quick
Look, atomic move/copy/trash behavior — **without the VFS core learning a
single Mac-specific fact**. Everything Mac lives in a plugin; the core
grows a small number of *generic* extension seams that any "foreign file
format" plugin can use.

The proof that the seams are generic: a second, unrelated plugin ships in
the same design — a **PE resource plugin** that extracts the embedded icon
from Windows `.exe`/`.dll`/`.scr` files (and standalone `.ico`) so they show
their real icon in Filer. Same hooks, zero shared code with the Mac plugin.

## The core model decision: xattrs, not sibling files

A classic Mac file is **one VFS record** carrying its Mac metadata as extra
record fields ("xattrs"), not a data file paired with an AppleDouble
`%Name` sibling:

```
{ id, name, type: "file", blob, mime, …,
  macType: "APPL", macCreator: "MSWD", finderFlags: …,
  forks: { rsrc: Blob } }
```

- `forks` is a **generic named-streams convention** (NTFS-ADS-shaped —
  nothing Mac about it in core): a record may carry named alternate
  streams; `rsrc` is just the name the Mac plugin uses. This is also what
  macOS itself does — on native filesystems the resource fork *is* an
  xattr (`com.apple.ResourceFork`); AppleDouble only exists for foreign
  filesystems. Modeling sibling pairs would model the workaround, not the
  thing.
- userFS records are schemaless IDB objects already (stickies hang
  `x/y/w/h/color` on records; Blobs structured-clone into IDB), so this
  costs the storage layer nothing.

What the single-record model buys (verified against the code):

- **Mutations are atomic by construction.** Move/copy/rename/trash touch
  one record — no companion-path loop in the dispatcher, no `%Old`→`%New`
  rename mapping, no orphaned-fork bugs. (This deletes the largest,
  riskiest core hook from the first draft of this plan.)
- `copy()` in `js/vfs/index.js` already spreads the whole record minus
  inode fields — fork + type/creator ride a copy with **zero changes**.
- Version history snapshots the full prior record, so forks are covered.
  One one-liner needed: add `"forks"` to `CONTENT_FIELDS` in
  `js/vfs/versions-policy.js` so a fork-only write *triggers* a snapshot.
- The Info window (`js/properties-window.js`) auto-renders unknown record
  fields, so the metadata surfaces for free.
- Nothing to hide in /Home — Filer shows one file because there *is* one.

**AppleDouble survives only as an interchange codec at four boundaries**
(detailed below): ingest of files from the wild, the Executor guest
mirror, export back to the outside world, and read-only mounts whose
records we can't rewrite.

## Where we are today (the seams already half-exist)

- **Executor already speaks AppleDouble** — in-guest. A file named `%MyApp`
  next to `MyApp` is its resource fork; BasiliskII `.rsrc`/`.finf` sibling
  folders work too (`js/apps/executor/help.md`). The host VFS knows
  nothing: `%MyApp` shows up in Filer as a meaningless second file, and a
  host-side rename of one half silently orphans the other.
- **Type/creator is already pc's open model.** `js/file-opener.js` resolves
  `entry.creator` → `opens`/`openMimes`/`openExts` — the classic Mac model,
  minus actual OSType codes. Wine already claims `.exe`/`.scr`, DOSBox
  `.com`/`.bat`.
- **Progressive async metadata already exists** — `js/type-detect.js`
  sniffs unknown `file` entries with wasm libmagic (off-thread,
  session-cached by `id:size`, never persisted) and
  `upgradeGlyphWhenDetected()` in `js/icon-glyph.js` repaints the icon when
  detection lands. This is exactly the channel plugin metadata needs — it's
  just not pluggable yet (hard-wired to libmagic, and it can only pick from
  five mime-family glyphs, not supply a raster icon).
- **Per-mount xattr overlay** — `vfs/index.js` mounts already stamp extra
  fields onto entries (`overlayMissing`). Decoration-at-listing-time
  precedent.
- **Pure-leaf parser precedent** — `js/vfs/iso9660.ts` (bun-tested,
  browser-free) is the template for the AppleDouble/resource-fork/PE
  parsers.

So the plan is less "build a plugin system" than "lift two hard-wired
behaviors into a registry, add one storage convention, then write two
registrants."

## The plugin surface (`js/vfs/plugins.js`)

A tiny registry, VFS-adjacent but format-agnostic. Nothing in it mentions
Mac, PE, forks-the-format, or icons-the-format — only generic
capabilities:

```js
registerVfsPlugin({
  id: "classic-mac",

  // ── Sync, cheap, name/shape-based. Runs on every list()/stat(). ──

  // Rewrite a directory listing — used ONLY for read-only mounts (and
  // not-yet-folded stragglers on writable ones): pair + hide sibling
  // container files, stamp derived fields onto the survivor. Pure
  // function of the entry list — no I/O allowed.
  decorateListing(dirPath, entries) => entries,

  // ── Ingest folding. Runs where foreign files enter the VFS. ──

  // Given a batch of incoming files (names + byte accessors), fold
  // container/sibling representations into single records-with-xattrs:
  // returns write plans ({ name, blob, fields, forks }) plus which
  // inputs were consumed. Used by external drop, archive extraction,
  // and the guest-mirror flush.
  foldIngest(batch) => Promise<FoldPlan | null>,

  // ── Async, content-based. Runs through the shared metadata
  //    channel (lazy, off-thread, session-cached). ──

  // Does this plugin want to look at this entry at all? Cheap gate:
  // extension / name pattern / stamped fields. No I/O.
  claims(entry) => boolean,

  // Read the record's bytes/forks via the injected reader and return
  // generic metadata: { mime?, kind?, description?, fields?, icon?,
  // openWith? }. `icon` is a glyph spec — including a raster
  // { fileImg: dataUrl }. `fields` is a label→value map for Info.
  inspect(entry, io) => Promise<Inspection | null>,

  // ── Export. Runs where records leave the VFS. ──

  // Serialize a record's xattrs/forks back into an interchange shape
  // (sibling files or a container) for OS drag-out / zipping / the
  // guest mirror. Inverse of foldIngest.
  materialize(record) => Promise<[{ name, bytes }]> | null,
})
```

Registration is **lazy in the app-registry style**: what registers at boot
is a feather-weight manifest — `id`, the `claims`/`decorateListing`
matchers (pure name tests), and a `() => import("./plugins/<id>/index.ts")`
thunk for the heavy half (`foldIngest`/`inspect`/`materialize`). Listing
decoration must not cost a module fetch; parsing may.

### Hook points in core (the complete list)

1. **The `forks` record convention** — `js/vfs/user-fs.js` documents it in
   the record-shape comment; `versions-policy.js` adds `"forks"` to
   `CONTENT_FIELDS`. Optionally a `readFork(path, name)` helper beside
   `readBlob` so consumers don't reach into record fields (per the storage
   abstraction rule). No dispatcher logic changes — schemaless records
   already carry it through write/copy/patch.
2. **`list()` / `stat()` in `js/vfs/index.js`** — after
   `reshape`/`mergeDerived`, run entries through each registered
   `decorateListing`. The only dispatcher-body change, same shape as the
   existing xattr overlay. In steady state it only does work on read-only
   mounts (ISOs, network peers, host folders) — writable records were
   folded at ingest and have no siblings. `stat()` on a hidden companion
   still resolves — hiding is a stamped `companionOf` field the shell
   surfaces filter on, not an ENOENT.
3. **Ingest seams call `foldIngest`** — `js/external-drop.js` (OS drops),
   Archiver's extraction path, and the guest-mirror flush
   (`applyMirrorJob` in `js/wasm-fs/index.ts`, via an opt-in hook the
   Executor driver enables). Each already batches incoming files; the
   fold runs on the batch before records are written.
4. **The metadata channel: generalize `js/type-detect.js`** into a
   provider chain. `detectEntry(entry)` becomes: for each plugin whose
   `claims()` passes → `inspect()`; libmagic stays as the built-in
   terminal provider. Cache exactly as today (`id:size` key, in-flight
   sharing, failures not pinned). Everything downstream — Quick Look's
   unknown-file card, `upgradeGlyphWhenDetected`, file-opener's sniff
   fallback — inherits plugin results with **no changes to their call
   sites**.
5. **Icon pipeline, two small changes in `js/icon-glyph.js`**:
   - `paintGlyph` grows one glyph kind: `{ fileImg }` — a raster icon
     rendered as-is (like `avatarImg`) plus `image-rendering: pixelated`
     (a 32×32 ICN# or ICO must upscale chunky, not blurry).
   - `upgradeGlyphWhenDetected` already repaints from `detection.icon`;
     once inspect() can return `{ fileImg }`, real extracted icons flow to
     Filer, Desktop, file picker, and Quick Look through the existing
     three call sites. Loosen its early-exit (today it bails when the
     glyph is already non-generic — a plugin icon should also beat the
     mime-family icon).
6. **Open routing — no new concept.** Plugins express "open me with X" via
   the existing model: `inspect()` may return `openWith: "<appId>"`;
   file-opener's sniff fallback (`sniffEntryMime` call site) checks it
   after `appForMime`. The Mac plugin returns `openWith: "executor"` for
   Mac apps/documents; the PE plugin returns nothing (Wine's `openExts`
   already routes `.exe`).
7. **Export seams call `materialize`** — OS drag-out and Archiver's
   compression path ask plugins to expand a record before serializing, so
   forks survive the round trip instead of being silently dropped.
8. **Info window** — `js/properties-window.js` renders `inspection.fields`
   as its own titled section ("Classic Mac", "Windows Executable") when
   the metadata channel has (or lazily produces) a result for the entry.
   One generic section renderer; labels come from the plugin.
9. **Quick Look** — nothing new needed for v1: the unknown-file card
   already consumes `detectEntry` and will show the plugin's description +
   icon. A richer per-plugin renderer (resource-fork browser) is a later
   opt-in via the existing per-type renderer table.

No mutation hooks at all: writable records are single records, and
read-only mounts can't mutate — the read-only residual needs only
decoration.

## Plugin #1: `classic-mac` (`js/vfs/plugins/classic-mac/`)

### Pure parser leaves (bun-tested, browser-free)

- **`appledouble.ts`** — parse **and emit** the AppleDouble container
  (magic `0x00051607`, version 2): entry table → **Finder Info**
  (type/creator OSTypes, Finder flags: `kIsInvisible`, `kHasCustomIcon`)
  and **Resource Fork** extents. Handles both the `%` (Executor/netatalk)
  and `._` (macOS-on-foreign-FS) sibling flavors — same container format,
  different naming. The emitter is what `materialize` and the guest mirror
  use.
- **`macbinary.ts`** — MacBinary I/II header sniff + decode (single-file
  container: header carries type/creator, then data + resource forks).
  `.bin` downloads from Macintosh Garden are this.
- **`resource-fork.ts`** — resource map parser: enumerate types/IDs/names,
  extract a resource's bytes. (Read-only; no writer.)
- **`mac-icons.ts`** — decode the classic icon family: `ICN#` (32×32 1-bit
  + mask), `icl4`/`icl8` (4/8-bit color w/ the standard CLUTs), `ics#`/
  `ics4`/`ics8` (16×16). Resolve an *application's* own icon via
  `BNDL`/`FREF`/owner-resource, and a file's custom icon (icon family with
  ID −16455 when `kHasCustomIcon` is set). Output: RGBA pixels + size —
  PNG/data-URL encoding happens host-side (one shared helper; parser
  stays DOM-free).

Test fixtures: tiny hand-built AppleDouble/MacBinary files generated by a
`scripts/build-mac-fixtures.mjs` (we control every byte, same posture as
the ISO builder), plus one or two real freeware binaries checked in under
`test-fixtures/` if licensing is clean.

### Behavior

- **`foldIngest`** — the pairing knowledge, applied once at the boundary:
  `%Name`/`._Name` + sibling `Name` → one record (`fields` from Finder
  Info, `forks.rsrc` from the fork extent); `.rsrc`/`.finf` folders fold
  their per-file contents onto the parent dir's files; `.bin` MacBinary
  unpacks to one record. Orphan forks (no data sibling) are left alone as
  plain files — visible, deletable, honest.
- **`decorateListing`** — the same pairing, virtually, for read-only
  mounts (a mounted ISO/HFS image full of `._` files, a peer's shared
  folder) and for legacy `%` pairs on writable mounts. Stamps
  `hasResourceFork`/`macType` hints on the data entry, `companionOf` on
  the fork entry. **Decided: existing pairs are never folded in place** —
  only new ingest produces folded records, so decoration is the permanent
  representation for legacy pairs, not a transition state.
  - **Consequence to resolve:** with no fold and no mutation-companion
    hook, renaming/trashing a legacy pair's data file in Filer would
    still orphan its hidden `%` fork — the original bug, surviving for
    exactly the legacy population. Two candidate fixes, decision pending:
    (a) *fold-on-mutation* — a mutation hitting a decorated pair folds it
    into one record first, then mutates (no proactive scanning; the pair
    only converts when the user acts on it); or (b) a shell-level
    ride-along where Filer/Desktop apply the same op to `companionOf`
    entries. (a) is less machinery and self-heals the legacy population;
    (b) keeps sibling files byte-identical forever.
- **`claims`** — records with `forks.rsrc`/`macType`, entries stamped by
  decoration, and standalone suspects by extension: `.bin`, `.sit`,
  `.hqx`, `.img`/`.dsk`/`.hfv` (HFS images — metadata only for now;
  mounting is a later phase).
- **`inspect`** — from the record's fields + fork (or, on read-only
  mounts, the sibling via the injected reader): return
  - `fields`: Type `APPL`, Creator `MSWD`, kind string, fork sizes, flags;
  - `description`: "Classic Mac application" / "MacWrite document" …;
  - `icon`: custom icon if flagged; else for `APPL` the app's own BNDL
    icon; else the generic Mac-doc glyph (color icons preferred, `ICN#`
    fallback, 32px family);
  - `openWith: "executor"` for `APPL` and for documents (Executor is the
    only thing that can run them).
  Resource parsing runs **in a worker** (below).
- **`materialize`** — record → `[{ Name, bytes }, { %Name, bytes }]`
  (AppleDouble emit), used by export and the guest mirror.
- **Executor mirror translation** (Executor-side code, not VFS core —
  `executor-window.ts` / a `createVfsMirror` hook): on seed/push into the
  guest, `materialize` records into `Name` + `%Name` pairs; on flush out,
  `foldIngest` guest-written `%` files back into the record's
  `forks.rsrc`. Until this lands, guest-written `%` files simply appear as
  records and decoration pairs them — graceful degradation, no flag day.
- **Executor handoff** — Executor's `openFile(entry)` grows a real
  implementation: if the entry isn't in the Mac folder, prompt to **move**
  it in (one record — the fork rides the move; move, not copy, so there's
  no diverging duplicate), then boot/focus the Mac. Entries on read-only
  sources (mounted ISOs, network peers) fall back to copy — a move is
  impossible there. **Decided: no in-guest auto-launch** — landing in the
  booted Mac with the file present (the user opens it in Executor's
  Browser) is the contract; a launch-injection bridge is explicitly out
  of scope here — tracked as follow-up in issue #638.
- **The Mac folder relocates: `/Home/Mac` → `/Home/Library/Mac`**
  (decided). This matches the app-managed-location pattern
  (`/Home/Library/Discs`, `/Home/Library/Machines`): the Mac's disk is
  Executor's managed data, not loose home clutter. Mechanics: add
  `/Home/Library/Mac` to `USER_WRITABLE_EXCEPTIONS` in `js/vfs/index.js`
  (drops into it via Filer must keep working), change `USER_DIR` in
  `executor-window.ts` (+ `DISKS_DIR`), one-time boot migration that
  moves an existing `/Home/Mac`'s contents, and update
  `js/apps/executor/help.md`.
- **Non-goals for v1**: editing type/creator from Info, `.sit`/`.hqx`
  extraction (Archiver follow-up), mounting HFS images in the *host* VFS
  (Phase 5 stretch).

## Plugin #2: `pe-icons` (`js/vfs/plugins/pe-icons/`)

The generality proof, and directly useful — Wine/DOSBox dirs full of
`setup.exe` currently all paint the same generic glyph.

- **`pe-resources.ts`** (pure, bun-tested) — MZ → PE headers → `.rsrc`
  section → `RT_GROUP_ICON` → pick the best member (largest ≤ 48px,
  highest bit depth) → `RT_ICON` bytes. Handle both DIB-format icon
  entries (synthesize the BMP header, honor the AND mask) and embedded-PNG
  entries (Vista+). Also 16-bit NE executables if cheap (many DOS-era
  Windows installers) — nice-to-have, gated on fixture availability.
- **`ico.ts`** — same decoder over standalone `.ico` files.
- **`claims`**: `.exe`/`.dll`/`.scr`/`.ico` extension (cheap gate), MZ
  magic confirmed in `inspect`.
- **`inspect`**: `icon: { fileImg }`, `fields` (machine, subsystem,
  linker era — fun Info content), no `openWith` (Wine's manifest already
  owns `.exe`/`.scr`).
- Uses no fold/materialize/decoration at all — a pure-inspect plugin,
  which is itself a useful data point that the capabilities compose à la
  carte.
- Non-goal: `.lnk` parsing, version-info strings — trivial follow-ups on
  the same parser if wanted.

Future registrants this architecture invites (not in scope, listed to
sanity-check the seams): Amiga `.info` sibling icons (a fold/decorate
format, like Mac), XDG `.desktop` launchers, ELF branding, ROM box art.

## Compute & caching discipline

- **All parsing off-thread** (`.claude/rules/workers.md`): one shared
  `js/vfs/plugins/inspect-worker.ts` module-worker hosting the pure
  parsers; the thin client posts `{ id, pluginId, head bytes / fork bytes }`
  and gets `{ id, inspection }` back, transferring pixel buffers. Lazy
  spawn on first `inspect`, macintalk-style death handling. Plugins read
  bounded slices (`readBlob(path).slice(...)`, `readFork(...)`) —
  AppleDouble headers are tiny; icon resources are KBs; never pull a whole
  `.dsk` onto any thread.
- **Session cache** exactly as `type-detect.js` today (`id:size`,
  in-flight dedup). **Decided: session-only at ship.** An IDB side-cache
  for extracted icon PNGs keyed by `(id, size)` stays on the shelf as a
  follow-up if cold-boot re-extraction proves noticeably slow — and if it
  comes, it's deliberately a cache, never a stamp on the record itself
  (records on read-only mounts can't take writes, and decoration must not
  tangle with user data).

## Phasing (each phase lands green + demoable on its own)

1. **Storage convention + ingest folding.** The `forks` record convention
   (+ the `CONTENT_FIELDS` one-liner, `readFork`); plugin registry with
   `foldIngest` + `decorateListing`; classic-mac's fold wired into
   external-drop; decoration pairs/hides legacy `%` pairs and read-only
   mounts (permanently — no in-place fold, per the decision above);
   folder-view/desktop honor `companionOf`; whichever legacy-pair
   mutation fix is chosen (fold-on-mutation vs. shell ride-along). Unit
   tests for fold/pairing; Playwright: drop a `Name`+`._Name` pair → one
   Filer entry; a legacy pair renames/trashes without orphaning.
   *(User-visible: fork clutter disappears and pairs stop getting
   orphaned.)*
2. **Metadata channel + Executor handoff.** Provider chain in
   type-detect; `inspect` worker; AppleDouble + MacBinary parsing;
   type/creator in Info + Quick Look description; `openWith` fallback
   routes Mac files to Executor with the move-in prompt; the
   `/Home/Library/Mac` relocation + migration.
3. **Icons.** `resource-fork.ts` + `mac-icons.ts`; `{ fileImg }` glyph
   kind + pixelated rendering; custom icons and APPL BNDL icons paint in
   Filer/Desktop/Quick Look/file picker.
4. **Executor round-trip + export.** `materialize` (AppleDouble emit);
   mirror translation in the Executor driver (guest sees `%` pairs, host
   sees one record); OS drag-out / Archiver zip preserve forks.
5. **PE plugin.** `pe-resources.ts`/`ico.ts` + fixtures; `.exe`/`.dll`/
   `.ico` icons in Filer. Proves no seam grew Mac-shaped.
6. **Stretch (separate proposals):** host-side HFS volume mounting
   (`hfs.ts` read-only backend à la `iso9660.ts`, double-click a `.dsk` to
   browse it in Filer with forks intact); a "rebuilt Desktop file" —
   scan installed APPLs' BNDLs to give *documents* their creator's doc
   icon; resource-fork browser in Quick Look; `.sit`/`.hqx` in Archiver.

## Decisions (Eric, 2026-07-17)

1. **Existing `%` pairs are never folded in place** — only new ingest
   produces folded records; decoration is the legacy pairs' permanent
   representation.
2. **Icon cache is session-only at ship** — IDB persistence only if
   cold-boot extraction proves slow in practice.
3. **Opening a Mac file outside the Mac folder: prompt, then MOVE it in**
   (not copy — no diverging duplicate), and the Mac folder itself
   relocates to **`/Home/Library/Mac`** (app-managed-location pattern).
   Read-only sources fall back to copy.
4. **No in-guest auto-launch in v1** — boot/focus with the file present
   is the contract; the user opens it from Executor's Browser. Auto-launch
   is a wanted follow-up, ticketed as issue #638.

## Open questions

1. **Legacy-pair mutation atomicity** (consequence of decision 1) —
   fold-on-mutation vs. a shell-level companion ride-along; see the
   `decorateListing` bullet for the trade-off.
2. **net-fs record transit** — verify the peer-share protocol passes whole
   records (so `forks`/`macType` survive a copy from a peer's shared
   folder); if it serializes a fixed field set, add the passthrough.
   (Implementation-time check, not a design fork.)
