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

## The core model: xattrs — and no AppleDouble anywhere in host code

A classic Mac file is **one VFS record** carrying its Mac metadata as extra
record fields ("xattrs"):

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
  filesystems.
- userFS records are schemaless IDB objects already (stickies hang
  `x/y/w/h/color` on records; Blobs structured-clone into IDB), so this
  costs the storage layer nothing.

**Decided (Eric): no AppleDouble support in host code, period.** pc never
parses, emits, pairs, hides, or otherwise understands `%Name`/`._Name`
sibling files. There is no `appledouble.ts`, no listing decoration, no
companion hiding, no fold-of-siblings. A file named `%Foo` or `._Foo` that
finds its way into the VFS is just an ordinary visible file with a funny
name — exactly what it is today. This works because the one place fork
bytes must take a file shape — inside Executor's guest filesystem — has a
simpler native format available (the BasiliskII `.rsrc`/`.finf` layout, see
the mirror section), and because the canonical way Mac software arrives is
**HFS disk images**, where forks are intact inside the image and never
touch the host file model at all.

What the single-record model buys (verified against the code):

- **Mutations are atomic by construction.** Move/copy/rename/trash touch
  one record — no companion machinery anywhere.
- `copy()` in `sdk/system/files.js` already spreads the whole record minus
  inode fields — fork + type/creator ride a copy with **zero changes**.
- Version history snapshots the full prior record, so forks are covered.
  One one-liner needed: add `"forks"` to `CONTENT_FIELDS` in
  `sdk/system/files/internal/versions-policy.js` so a fork-only write *triggers* a snapshot.
- The Info window (`shell/file-manager/properties-window.js`) auto-renders unknown record
  fields, so the metadata surfaces for free.
- Nothing is ever hidden — Filer shows one file because there *is* one.

What dropping AppleDouble costs (accepted):

- Zips/folders dragged from a modern Mac may contain `._*` entries; their
  forks are not recovered and the `._` files show as visible clutter
  (deletable, harmless). Classic software doesn't arrive that way — disk
  images are the path, and help.md already says so.
- Legacy `%` pairs already in the Mac folder from prior Executor use stay
  exactly as they are today: two plain files host-side, still understood
  as a fork pair *in-guest* (Executor's own AppleDouble handler remains
  compiled into the engine — "no AppleDouble" is about *our* code, not
  about ripping it out of Executor). No migration, no special casing.
- Plain drag-out/zip export doesn't preserve forks (same as copying a Mac
  file to any foreign filesystem). A "save as MacBinary" exporter is a
  possible follow-up, not v1.

## Where we are today (the seams already half-exist)

- **Executor 2000's local volume has pluggable metadata handlers** — it
  natively understands both AppleDouble `%` siblings and BasiliskII-style
  `.rsrc`/`.finf` folders (`apps/executor/help.md`,
  `vendor/executor/SOURCE.md`). The host VFS knows nothing of either.
- **Type/creator is already pc's open model.** `sdk/system/files/internal/file-opener.js` resolves
  `entry.creator` → `opens`/`openMimes`/`openExts` — the classic Mac model,
  minus actual OSType codes. Wine already claims `.exe`/`.scr`, DOSBox
  `.com`/`.bat`.
- **Progressive async metadata already exists** — `sdk/system/files/internal/type-detect.js`
  sniffs unknown `file` entries with wasm libmagic (off-thread,
  session-cached by `id:size`, never persisted) and
  `upgradeGlyphWhenDetected()` in `sdk/system/icons.js` repaints the icon when
  detection lands. This is exactly the channel plugin metadata needs — it's
  just not pluggable yet (hard-wired to libmagic, and it can only pick from
  five mime-family glyphs, not supply a raster icon).
- **Pure-leaf parser precedent** — `sdk/system/files/internal/iso9660.ts` (bun-tested,
  browser-free) is the template for the MacBinary/resource-fork/PE parsers.

So the plan is less "build a plugin system" than "lift one hard-wired
behavior into a registry, add one storage convention, then write two
registrants."

## The plugin surface (`sdk/system/files/internal/plugins.js`)

A tiny registry, VFS-adjacent but format-agnostic. Nothing in it mentions
Mac, PE, forks-the-format, or icons-the-format — only generic
capabilities. Deliberately minimal: capabilities exist only where a real
registrant needs them (project ethos), and after the no-AppleDouble
decision only two are needed:

```js
registerVfsPlugin({
  id: "classic-mac",

  // Cheap gate: does this plugin want to look at this entry at all?
  // Extension / stamped-field test. No I/O.
  claims(entry) => boolean,

  // Read the record's bytes/forks via the injected reader and return
  // generic metadata: { mime?, kind?, description?, fields?, icon?,
  // openWith? }. `icon` is a glyph spec — including a raster
  // { fileImg: dataUrl }. `fields` is a label→value map for Info.
  // Runs through the shared metadata channel (lazy, off-thread,
  // session-cached).
  inspect(entry, io) => Promise<Inspection | null>,

  // Optional: fold a single-file container arriving at an ingest
  // boundary (external drop, archive extraction) into a record with
  // xattrs — MacBinary .bin → { blob, fields, forks }. One input file,
  // one record out; there is NO multi-file/sibling folding.
  foldIngest(name, bytes) => Promise<FoldPlan | null>,
})
```

(Listing decoration, sibling pairing/hiding, and a `materialize` export
hook existed in earlier drafts and are **gone** — they only served
AppleDouble.)

Registration is **lazy in the app-registry style**: what registers at boot
is a feather-weight manifest — `id`, the `claims` matchers (pure name
tests), and a `() => import("./plugins/<id>/index.ts")` thunk for the
heavy half (`inspect`/`foldIngest`).

### Hook points in core (the complete list)

1. **The `forks` record convention** — `sdk/system/files/internal/user-fs.js` documents it in
   the record-shape comment; `versions-policy.js` adds `"forks"` to
   `CONTENT_FIELDS`. Optionally a `readFork(path, name)` helper beside
   `readBlob` so consumers don't reach into record fields (per the storage
   abstraction rule). No dispatcher logic changes — schemaless records
   already carry it through write/copy/patch.
2. **The metadata channel: generalize `sdk/system/files/internal/type-detect.js`** into a
   provider chain. `detectEntry(entry)` becomes: for each plugin whose
   `claims()` passes → `inspect()`; libmagic stays as the built-in
   terminal provider. Cache exactly as today (`id:size` key, in-flight
   sharing, failures not pinned). Everything downstream — Quick Look's
   unknown-file card, `upgradeGlyphWhenDetected`, file-opener's sniff
   fallback — inherits plugin results with **no changes to their call
   sites**.
3. **Ingest seams call `foldIngest`** — `shell/file-manager/external-drop.js` (OS drops)
   and Archiver's extraction path offer each incoming file to the plugins;
   a fold replaces that one file's write with the plan's record. Single
   file in, single record out.
4. **Icon pipeline, two small changes in `sdk/system/icons.js`**:
   - `paintGlyph` grows one glyph kind: `{ fileImg }` — a raster icon
     rendered as-is (like `avatarImg`) plus `image-rendering: pixelated`
     (a 32×32 ICN# or ICO must upscale chunky, not blurry).
   - `upgradeGlyphWhenDetected` already repaints from `detection.icon`;
     once inspect() can return `{ fileImg }`, real extracted icons flow to
     Filer, Desktop, file picker, and Quick Look through the existing
     three call sites. Loosen its early-exit (today it bails when the
     glyph is already non-generic — a plugin icon should also beat the
     mime-family icon).
5. **Open routing — no new concept.** Plugins express "open me with X" via
   the existing model: `inspect()` may return `openWith: "<appId>"`;
   file-opener's sniff fallback (`sniffEntryMime` call site) checks it
   after `appForMime`. The Mac plugin returns `openWith: "executor"` for
   Mac apps/documents; the PE plugin returns nothing (Wine's `openExts`
   already routes `.exe`).
6. **Info window** — `shell/file-manager/properties-window.js` renders `inspection.fields`
   as its own titled section ("Classic Mac", "Windows Executable") when
   the metadata channel has (or lazily produces) a result for the entry.
   One generic section renderer; labels come from the plugin.
7. **Quick Look** — nothing new needed for v1: the unknown-file card
   already consumes `detectEntry` and will show the plugin's description +
   icon. A richer per-plugin renderer (resource-fork browser) is a later
   opt-in via the existing per-type renderer table.

No listing hooks, no mutation hooks, no hiding — the dispatcher body is
untouched except for nothing at all: every hook above lives in the
metadata/ingest/icon layers around the VFS, not in `vfs/index.js`.

## Plugin #1: `classic-mac` (`sdk/system/files/internal/plugins/classic-mac/`)

### Pure parser leaves (bun-tested, browser-free)

- **`macbinary.ts`** — MacBinary I/II header sniff + decode (single-file
  container: header carries type/creator, then data + resource forks).
  `.bin` downloads from Macintosh Garden are this. The one container
  format we parse — it's a genuinely single-file interchange format, so it
  folds to one record with no sibling semantics.
- **`resource-fork.ts`** — resource map parser: enumerate types/IDs/names,
  extract a resource's bytes. Operates on fork *bytes* wherever they live
  (a record's `forks.rsrc`, a MacBinary segment). Read-only; no writer.
- **`mac-icons.ts`** — decode the classic icon family: `ICN#` (32×32 1-bit
  + mask), `icl4`/`icl8` (4/8-bit color w/ the standard CLUTs), `ics#`/
  `ics4`/`ics8` (16×16). Resolve an *application's* own icon via
  `BNDL`/`FREF`/owner-resource, and a file's custom icon (icon family with
  ID −16455 when `kHasCustomIcon` is set). Output: RGBA pixels + size —
  PNG/data-URL encoding happens host-side (one shared helper; parser
  stays DOM-free).
- **`finder-info.ts`** — encode/decode the tiny BasiliskII `.finf` Finder
  info struct (type/creator/flags as a fixed ~16-byte record). Used only
  by the Executor mirror translation; trivially small.

Test fixtures: tiny hand-built MacBinary/fork files generated by a
`scripts/build-mac-fixtures.mjs` (we control every byte, same posture as
the ISO builder), plus one or two real freeware binaries checked in under
`test-fixtures/` if licensing is clean.

### Behavior

- **`claims`** — records carrying `forks.rsrc`/`macType`, plus standalone
  suspects by extension: `.bin` (MacBinary), `.sit`, `.hqx` (identify +
  describe only), `.img`/`.dsk`/`.hfv` (HFS images — metadata only for
  now; mounting is a later phase).
- **`foldIngest`** — MacBinary only: a dropped/extracted `.bin` becomes
  one record (`blob` = data fork, `fields` from the header,
  `forks.rsrc`). Nothing else folds; `._`/`%` files in a dropped batch
  are written through as the plain files they are.
- **`inspect`** — from the record's fields + fork: return
  - `fields`: Type `APPL`, Creator `MSWD`, kind string, fork sizes, flags;
  - `description`: "Classic Mac application" / "MacWrite document" …;
  - `icon`: custom icon if flagged; else for `APPL` the app's own BNDL
    icon; else the generic Mac-doc glyph (color icons preferred, `ICN#`
    fallback, 32px family);
  - `openWith: "executor"` for `APPL` and for documents (Executor is the
    only thing that can run them).
  Resource parsing runs **in a worker** (below).
- **Executor handoff** — Executor's `openFile(entry)` grows a real
  implementation: if the entry isn't in the Mac folder, prompt to **move**
  it in (one record — the fork rides the move; move, not copy, so there's
  no diverging duplicate), then boot/focus the Mac. Entries on read-only
  sources (mounted ISOs, network peers) fall back to copy — a move is
  impossible there. **No in-guest auto-launch in v1** — the user opens it
  from Executor's Browser; auto-launch is ticketed as issue #638.
- **The Mac folder relocates: `/Home/Mac` → `/Home/Library/Mac`**
  (decided). Matches the app-managed-location pattern
  (`/Home/Library/Discs`, `/Home/Library/Machines`). Mechanics: add
  `/Home/Library/Mac` to `USER_WRITABLE_EXCEPTIONS` in `sdk/system/files.js`
  (drops into it via Filer must keep working), change `USER_DIR` in
  `executor-window.ts` (+ `DISKS_DIR`), one-time boot migration that
  moves an existing `/Home/Mac`'s contents, and update
  `apps/executor/help.md`.

### The Executor bridge — a pc-VFS metadata handler in the engine (primary)

Executor 2000's local volume resolves each file's Mac metadata through a
**pluggable `ItemFactory`** (`src/file/localvolume/item.h` upstream). Four
implementations ship: `appledouble.cpp` (`%` siblings), `basilisk.cpp`
(`.rsrc`/`.finf` dirs), `mac.cpp` (native macOS xattrs/forks on Mac
hosts), `plain.cpp` (no metadata). A factory answers
`createItemForDirEntry` (probe + build the `Item`), `createFile`
(new-file creation), `isHidden` (hide sidecar artifacts from the HFS
view); its `FileItem` carries `getInfo()`/`setInfo()` (Finder info) and
`open()`/`openRF()` (data/resource-fork streams). `mac.cpp` is upstream's
own proof that a factory can back metadata with *host xattrs* — we write
the same thing where the host is pc's VFS records.

**Decided direction: a fifth factory, `yorevfs`** (new patch in
`vendor/executor/patches/`, alongside the pcbridge rootless-windows
patch), so the guest reads/writes the host record's xattrs **live** — no
sidecar files exist in either filesystem, no fold/materialize step, no
two-representation drift:

- **Bridge mechanism:** a small C ABI (`pc_xattr_get_finfo`/`set_finfo`/
  `open_fork`/`read`/`write`/`set_eof`) implemented with
  `MAIN_THREAD_EM_ASM` — the synchronous pthread→main proxy. Precedent is
  already load-bearing in our build: every FS syscall is proxied to the
  main runtime thread under PROXY_TO_PTHREAD (that's what makes
  `FS.trackingDelegate` fire in page JS), and SDL audio uses the same
  sync-proxy mechanism.
- **JS side:** an `executor-metadata.ts` service (main thread) holding
  the volume's metadata table — seeded pre-boot from the records (the
  mirror already walks the whole tree pre-boot; forks ride the same
  pass), serving `getInfo`/fork reads synchronously from memory, and
  flushing guest mutations async into the records'
  `forks.rsrc`/`macType`/`macCreator` with the mirror's echo
  suppression. `openRF` pulls the whole fork into a wasm-side buffer
  (forks are KBs–MBs) and flushes on write/close.
- **Registration order:** `yorevfs` first; `basilisk`/`appledouble` stay
  active behind it, so legacy `%` pairs and `.rsrc` dirs on the volume
  keep working untouched in-guest (host-side they remain plain visible
  files — no machinery). New files are created through our factory, so
  `%` sidecars can never come into existence on the mirrored volume —
  the "default handler for new files" question is resolved by
  construction.
- **Costs:** real engine C++ (though smaller than the rootless-windows
  bridge we already carry); the exact `Item`/`OpenFile` subclass shapes
  need reading at our pinned rev; frequent `getInfo` calls during
  Browser directory listings each pay a sync proxy hop (likely fine —
  every FS syscall already does; an engine-side FInfo cache is the
  mitigation); any engine change means the per-session emsdk rebuild
  (`.claude/rules/vendoring.md`).

**Plan B (zero engine changes) — SHIPPED FIRST (PR #648):**
mirror-boundary translation to the BasiliskII layout Executor already
reads natively — inbound, a record with `forks.rsrc`/`macType`
materializes as `Name` + `.rsrc/Name` (raw-byte copy) + `.finf/Name`
(16-byte FInfo; format verified against upstream `basilisk.cpp`);
outbound, guest writes touching `.rsrc/`/`.finf/` fold into the owning
record instead of creating host records
(`sdk/system/files/internal/plugins/classic-mac/basilisk-sidecars.ts` + the driver wiring
in `executor-window.ts`). The `yorevfs` factory remains the intended end
state — building it requires the emscripten toolchain, so it ships in
its own engine-rebuild PR and simply replaces the sidecar translation
when it lands.

## Plugin #2: `pe-icons` (`sdk/system/files/internal/plugins/pe-icons/`)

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
- A pure-inspect plugin — uses no `foldIngest` at all, a useful data point
  that the capabilities compose à la carte.
- Non-goal: `.lnk` parsing, version-info strings — trivial follow-ups on
  the same parser if wanted.

Future registrants this architecture invites (not in scope, listed to
sanity-check the seams): XDG `.desktop` launchers, ELF branding, ROM box
art. (Amiga `.info` sibling icons would need a pairing capability we
deliberately don't have — if that day comes, it gets designed with its
real caller, not speculatively.)

## Compute & caching discipline

- **All parsing off-thread** (`.claude/rules/workers.md`): one shared
  `sdk/system/files/internal/plugins/inspect-worker.ts` module-worker hosting the pure
  parsers; the thin client posts `{ id, pluginId, head bytes / fork bytes }`
  and gets `{ id, inspection }` back, transferring pixel buffers. Lazy
  spawn on first `inspect`, macintalk-style death handling. Plugins read
  bounded slices (`readBlob(path).slice(...)`, `readFork(...)`) —
  MacBinary headers are tiny; icon resources are KBs; never pull a whole
  `.dsk` onto any thread.
- **Session cache** exactly as `type-detect.js` today (`id:size`,
  in-flight dedup). **Decided: session-only at ship.** An IDB side-cache
  for extracted icon PNGs keyed by `(id, size)` stays on the shelf as a
  follow-up if cold-boot re-extraction proves noticeably slow — and if it
  comes, it's deliberately a cache, never a stamp on the record itself.

## Phasing (each phase lands green + demoable on its own)

1. **Storage convention + metadata channel.** The `forks` record
   convention (+ the `CONTENT_FIELDS` one-liner, `readFork`); plugin
   registry (`claims`/`inspect`/`foldIngest`); provider chain in
   type-detect; `inspect` worker; MacBinary parsing + `.bin` ingest fold;
   type/creator in Info + Quick Look description; `openWith` routes Mac
   files to Executor with the move-in prompt; the `/Home/Library/Mac`
   relocation + migration. *(User-visible: a `.bin` drop becomes one real
   Mac file; Info shows Type/Creator; double-click offers to move it into
   the Mac.)*
2. **Icons.** `resource-fork.ts` + `mac-icons.ts`; `{ fileImg }` glyph
   kind + pixelated rendering; custom icons and APPL BNDL icons paint in
   Filer/Desktop/Quick Look/file picker.
3. **Executor bridge.** The `yorevfs` ItemFactory engine patch + the
   `executor-metadata.ts` main-thread service (fallback: the BasiliskII-
   layout mirror translation — see "The Executor bridge" section).
   *(User-visible: a file saved by a Mac app is ONE host record with its
   fork attached — and it round-trips live.)*
4. **PE plugin.** `pe-resources.ts`/`ico.ts` + fixtures; `.exe`/`.dll`/
   `.ico` icons in Filer. Proves no seam grew Mac-shaped.
5. **Stretch (separate proposals):** host-side HFS volume mounting
   (`hfs.ts` read-only backend à la `iso9660.ts`, double-click a `.dsk` to
   browse it in Filer with forks intact); a "rebuilt Desktop file" —
   scan installed APPLs' BNDLs to give *documents* their creator's doc
   icon; resource-fork browser in Quick Look; MacBinary *export* ("save as
   .bin" so forks survive drag-out); `.sit`/`.hqx` in Archiver.

## Decisions (Eric, 2026-07-17)

1. **No AppleDouble support in host code at all** — no parsing, pairing,
   hiding, or emitting of `%`/`._` siblings anywhere in pc. They're plain
   visible files. Forks reach the guest through a **`yorevfs` metadata
   handler in the engine** that reads/writes the host records' xattrs
   live (fallback: BasiliskII `.rsrc`/`.finf` translation at the mirror —
   raw bytes, no container format). MacBinary (a single-file format)
   remains the one Mac container pc parses.
2. **Icon cache is session-only at ship** — IDB persistence only if
   cold-boot extraction proves slow in practice.
3. **Opening a Mac file outside the Mac folder: prompt, then MOVE it in**
   (not copy — no diverging duplicate), and the Mac folder itself
   relocates to **`/Home/Library/Mac`** (app-managed-location pattern).
   Read-only sources fall back to copy.
4. **No in-guest auto-launch in v1** — boot/focus with the file present
   is the contract; the user opens it from Executor's Browser. Auto-launch
   is a wanted follow-up, ticketed as issue #638.

(Superseded from earlier drafts by decision 1: the sibling
pairing/hiding/decoration machinery, the fold-vs-sweep question for
legacy pairs, and the legacy-pair mutation-atomicity question — all moot
now that siblings are just plain files.)

## Open questions

1. **`ItemFactory` shapes at the pinned rev** — read
   `src/file/localvolume/` at `27bc5d88` before phase 3: the exact
   `Item`/`FileItem`/`OpenFile` subclass surface the `yorevfs` factory must
   implement, how factories are ordered/selected, and which factory
   `createFile` routes through. Decides yorevfs vs. the plan-B translation.
   (Implementation-time check.)
2. **net-fs record transit** — verify the peer-share protocol passes whole
   records (so `forks`/`macType` survive a copy from a peer's shared
   folder); if it serializes a fixed field set, add the passthrough.
   (Implementation-time check, not a design fork.)
