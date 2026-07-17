# Classic Mac files in the host VFS — a plugin architecture plan

Goal: make classic Mac files first-class citizens of pc's own filesystem —
type/creator codes, resource forks, real Mac icons in Filer/Desktop/Quick
Look, sane move/copy/trash behavior for fork siblings — **without the VFS
core learning a single Mac-specific fact**. Everything Mac lives in a
plugin; the core grows a small number of *generic* extension seams that any
"foreign file format" plugin can use.

The proof that the seams are generic: a second, unrelated plugin ships in
the same design — a **PE resource plugin** that extracts the embedded icon
from Windows `.exe`/`.dll`/`.scr` files (and standalone `.ico`) so they show
their real icon in Filer. Same hooks, zero shared code with the Mac plugin.

## Where we are today (the seams already half-exist)

The codebase already has most of the extension points in embryonic,
hard-wired form:

- **Executor already speaks AppleDouble** — in-guest. A file named `%MyApp`
  next to `MyApp` is its resource fork; BasiliskII `.rsrc`/`.finf` sibling
  folders work too (`js/apps/executor/help.md`). The host VFS knows nothing:
  `%MyApp` shows up in Filer as a meaningless second file, and a host-side
  move/rename/trash of one half silently orphans the other.
- **Type/creator is already pc's open model.** `js/file-opener.js` resolves
  `entry.creator` → `opens`/`openMimes`/`openExts` — the classic Mac model,
  minus actual OSType codes. Wine already claims `.exe`/`.scr`, DOSBox
  `.com`/`.bat`.
- **Progressive async metadata already exists** — `js/type-detect.js` sniffs
  unknown `file` entries with wasm libmagic (off-thread, session-cached by
  `id:size`, never persisted) and `upgradeGlyphWhenDetected()` in
  `js/icon-glyph.js` repaints the icon when detection lands. This is exactly
  the channel plugin metadata needs — it's just not pluggable yet
  (hard-wired to libmagic, and it can only pick from five mime-family
  glyphs, not supply a raster icon).
- **Per-mount xattr overlay** — `vfs/index.js` mounts can stamp extra fields
  onto entries (`overlayMissing`). Decoration-at-listing-time precedent.
- **The Info window auto-renders unknown record fields**
  (`js/properties-window.js` `SYSTEM_FIELDS` skip-list), so decorated fields
  surface for free.
- **Pure-leaf parser precedent** — `js/vfs/iso9660.ts` (bun-tested, browser
  free) is the template for the AppleDouble/resource-fork/PE parsers.

So the plan is less "build a plugin system" than "lift three hard-wired
behaviors into a registry, then write two registrants."

## The plugin surface (`js/vfs/plugins.js`)

A tiny registry, VFS-adjacent but format-agnostic. Nothing in it mentions
Mac, PE, forks, or icons-the-format — only generic capabilities:

```js
registerVfsPlugin({
  id: "classic-mac",

  // ── Sync, cheap, name/shape-based. Runs on every list()/stat(). ──

  // Rewrite a directory listing: hide entries (fork siblings), stamp
  // cheap derived fields onto survivors (hasCompanions: true). Pure
  // function of the entry list — no I/O allowed.
  decorateListing(dirPath, entries) => entries,

  // Companion paths that must ride along when `path` is moved/copied/
  // renamed/trashed/deleted (again name-based, but may stat siblings —
  // this one is async and only runs on mutations, which are rare).
  companions(path, entry) => Promise<string[]>,

  // ── Async, content-based. Runs through the shared metadata
  //    channel (lazy, off-thread, session-cached). ──

  // Does this plugin want to look at this entry at all? Cheap gate:
  // extension / name pattern / entry.type. No I/O.
  claims(entry) => boolean,

  // Read (slices of) the file + companions via the injected reader and
  // return generic metadata: { mime?, kind?, description?, fields?,
  // icon?, openWith? }. `icon` is a glyph spec — including a raster
  // { fileImg: dataUrl }. `fields` is a label→value map for Info.
  inspect(entry, io) => Promise<Inspection | null>,
})
```

Registration is **lazy in the app-registry style**: what registers at boot
is a feather-weight manifest — `id`, the `claims`/`decorateListing`
matchers (pure name tests), and a `() => import("./plugins/<id>/index.ts")`
thunk for the heavy half (`companions` + `inspect`). Listing decoration
must not cost a module fetch; parsing may.

### Hook points in core (the complete list)

1. **`list()` / `stat()` in `js/vfs/index.js`** — after `reshape`/
   `mergeDerived`, run entries through each registered `decorateListing`.
   This is the only dispatcher-body change. It stays format-blind: it runs
   an array→array function per plugin, same shape as the existing xattr
   overlay. `stat()` on a hidden companion still resolves (apps and the
   mirror need raw access — hiding is a *shell* concern, so hidden-ness is
   a stamped field `companionOf`/`hidden: true` that folder-view/desktop
   filter on, not an ENOENT).
2. **Mutations in `js/vfs/index.js`** (`move`, `copy`, `rename`,
   `moveToTrash`, `restoreFromTrash`, `remove`) — one generic loop: resolve
   `companions(path)` across plugins, apply the same operation to each
   companion (destination names re-derived by the plugin: it returns
   `[{ path, renameTo? }]` so `%Old` can become `%New` on rename). Trash
   restore restores the pair. Failure on a companion is a warning, not a
   rollback — same posture as today's best-effort trash sweep.
3. **The metadata channel: generalize `js/type-detect.js`** into a provider
   chain. `detectEntry(entry)` becomes: for each plugin whose `claims()`
   passes → `inspect()`; libmagic stays as the built-in terminal provider.
   Cache exactly as today (`id:size` key, in-flight sharing, failures not
   pinned). Everything downstream — Quick Look's unknown-file card,
   `upgradeGlyphWhenDetected`, file-opener's sniff fallback — inherits
   plugin results with **no changes to their call sites**.
4. **Icon pipeline, two small changes in `js/icon-glyph.js`**:
   - `paintGlyph` grows one glyph kind: `{ fileImg }` — a raster icon
     rendered as-is (like `avatarImg`) plus `image-rendering: pixelated`
     (a 32×32 ICN# or ICO must upscale chunky, not blurry).
   - `upgradeGlyphWhenDetected` already repaints from `detection.icon`;
     once inspect() can return `{ fileImg }`, real extracted icons flow to
     Filer, Desktop, file picker, and Quick Look through the existing three
     call sites. Loosen its early-exit (today it bails when the glyph is
     already non-generic — a plugin icon should also beat the mime-family
     icon).
5. **Open routing — no new concept.** Plugins express "open me with X" via
   the existing model: `inspect()` may return `openWith: "<appId>"`;
   file-opener's sniff fallback (`sniffEntryMime` call site) checks it
   after `appForMime`. The Mac plugin returns `openWith: "executor"` for
   Mac apps/documents; the PE plugin returns nothing (Wine's `openExts`
   already routes `.exe`).
6. **Info window** — `js/properties-window.js` renders `inspection.fields`
   as its own titled section ("Classic Mac", "Windows Executable") when the
   metadata channel has (or lazily produces) a result for the entry. One
   generic section renderer; labels come from the plugin.
7. **Quick Look** — nothing new needed for v1: the unknown-file card
   already consumes `detectEntry` and will show the plugin's description +
   icon. A richer per-plugin renderer (resource-fork browser) is a later
   opt-in via the existing per-type renderer table.

That's the whole core diff: two dispatcher touch points (listing
decoration, mutation companions), one provider chain where a single
provider used to be, one glyph kind, one Info section, one opener fallback
line. Every one of them is generic.

## Plugin #1: `classic-mac` (`js/vfs/plugins/classic-mac/`)

### Pure parser leaves (bun-tested, browser-free)

- **`appledouble.ts`** — parse the AppleDouble container (magic
  `0x00051607`, version 2): entry table → **Finder Info** (type/creator
  OSTypes, Finder flags: `kIsInvisible`, `kHasCustomIcon`) and **Resource
  Fork** extents. Also emit AppleDouble (needed later if we ever *create*
  forks host-side; cheap to include with the parser). Handles both the `%`
  (Executor/netatalk) and `._` (macOS-on-foreign-FS) sibling flavors — same
  container format, different naming.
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
  PNG/data-URL encoding happens host-side (one shared helper; parser stays
  DOM-free).

Test fixtures: tiny hand-built AppleDouble/MacBinary files generated by a
`scripts/build-mac-fixtures.mjs` (we control every byte, same posture as
the ISO builder), plus one or two real freeware binaries checked in under
`test-fixtures/` if licensing is clean.

### Behavior

- **`decorateListing`** — name-driven pairing:
  - `%Name` / `._Name` with a sibling `Name` → stamp the sibling
    `hasResourceFork: true`, stamp the fork entry `companionOf: "<Name>"`
    (shell hides it). An *orphan* `%Name` (no data sibling) stays visible —
    hiding it would make it undiscoverable and undeletable.
  - `.rsrc` / `.finf` folders (BasiliskII convention) → stamp
    `companionOf` on the folder; their per-file contents pair with the
    parent dir's files.
- **`companions`** — the same pairing, returned as mutation ride-alongs
  with rename mapping (`Name→New` implies `%Name→%New`, and the matching
  child inside `.rsrc`/`.finf`).
- **`claims`** — `hasResourceFork` entries, `%`/`._` orphans, and
  standalone suspects by extension: `.bin` (MacBinary), `.sit`, `.hqx`,
  `.img`/`.dsk`/`.hfv` (HFS images — metadata only for now; mounting is a
  later phase).
- **`inspect`** — read Finder info from the AppleDouble sibling (or
  MacBinary header): return
  - `fields`: Type `APPL`, Creator `MSWD`, kind string, fork sizes, flags;
  - `description`: "Classic Mac application" / "MacWrite document" …;
  - `icon`: custom icon if flagged; else for `APPL` the app's own BNDL
    icon; else the generic Mac-doc glyph (color icons preferred, `ICN#`
    fallback, 32px family);
  - `openWith: "executor"` for `APPL` and for documents (Executor is the
    only thing that can run them).
  Resource parsing runs **in a worker** (below).
- **Executor handoff** — Executor's `openFile(entry)` grows a real
  implementation: if the entry isn't under `/Home/Mac`, offer to copy it
  (plus companions — the plugin's `companions()` is reusable here) into
  `/Home/Mac`, then boot/focus the Mac. In-guest auto-launch of the app is
  an Executor-side follow-up (out of scope for the VFS work).
- **Non-goals for v1**: writing/creating forks host-side, editing
  type/creator from Info, `.sit`/`.hqx` extraction (Archiver follow-up),
  mounting HFS images in the *host* VFS (Phase 5 stretch).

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
- Non-goal: `.lnk` parsing, version-info strings — trivial follow-ups on
  the same parser if wanted.

Future registrants this architecture invites (not in scope, listed to
sanity-check the seams): Amiga `.info` sibling icons (a *pairing* format,
like Mac), XDG `.desktop` launchers, ELF branding, ROM box art.

## Compute & caching discipline

- **All parsing off-thread** (`.claude/rules/workers.md`): one shared
  `js/vfs/plugins/inspect-worker.ts` module-worker hosting the pure
  parsers; the thin client posts `{ id, pluginId, head bytes / fork bytes }`
  and gets `{ id, inspection }` back, transferring pixel buffers. Lazy
  spawn on first `inspect`, macintalk-style death handling. Plugins read
  bounded slices (`readBlob(path).slice(...)`) — AppleDouble headers are
  tiny; icon resources are KBs; never pull a whole `.dsk` onto any thread.
- **Session cache** exactly as `type-detect.js` today (`id:size`, in-flight
  dedup). **Phase-2 option**: a small IDB side-cache for extracted icon
  PNGs keyed by `(id, size)` so icons survive reload without re-parsing —
  deliberately a cache, never a stamp on the record itself (records on
  read-only mounts can't take writes; stamping userFS records would tangle
  decoration with user data and shared-folder sync).

## Phasing (each phase lands green + demoable on its own)

1. **Plugin runtime + pairing.** `plugins.js` registry; `list`/`stat`
   decoration hook; mutation-companion loop; classic-mac's name-based
   pairing + hiding; folder-view/desktop honor `companionOf`. Unit tests
   for the registry + pairing; Playwright: `%Foo` invisible, rename/trash
   moves the pair atomically. *(User-visible: fork clutter disappears from
   /Home/Mac and pairs stop getting orphaned.)*
2. **Metadata channel.** Provider chain in type-detect; `inspect` worker;
   AppleDouble + MacBinary parsing; type/creator in Info + Quick Look
   description; `openWith` fallback routes Mac files to Executor.
3. **Icons.** `resource-fork.ts` + `mac-icons.ts`; `{ fileImg }` glyph
   kind + pixelated rendering; custom icons and APPL BNDL icons paint in
   Filer/Desktop/Quick Look/file picker.
4. **PE plugin.** `pe-resources.ts`/`ico.ts` + fixtures; `.exe`/`.dll`/
   `.ico` icons in Filer. Proves no seam grew Mac-shaped.
5. **Stretch (separate proposals):** host-side HFS volume mounting
   (`hfs.ts` read-only backend à la `iso9660.ts`, double-click a `.dsk` to
   browse it in Filer with forks intact); a "rebuilt Desktop file" —
   scan installed APPLs' BNDLs to give *documents* their creator's doc
   icon; resource-fork browser in Quick Look; `.sit`/`.hqx` in Archiver.

## Open questions

1. **Hidden-companion escape hatch** — is stamped-hidden (with raw access
   preserved for apps) enough, or does Filer eventually want a "show
   system files" toggle? Plan assumes stamp-only for now.
2. **Icon persistence** — ship session-only first; is the IDB icon cache
   worth it immediately (cold-boot Filer full of Mac apps re-extracts every
   icon once per session)?
3. **Double-click semantics for a Mac app outside /Home/Mac** — copy-in
   prompt (planned) vs. silently mirroring a read-only view; and should
   Executor try to auto-launch the app in-guest once booted?
