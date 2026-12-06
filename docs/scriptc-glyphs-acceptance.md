# First scriptc app: Glyphs acceptance

**Issue:** #2266

The milestone is **the real Glyphs factory, view, lifecycle and assets in one
native window produced by scriptc**. First prove an interactive toolkit
textfield/button window. Then prove Glyphs. The full desktop, Wren/Calc,
Wasmtime engines and single-file packaging are later milestones.

## Evidence rules

Use these runtime labels consistently:

| Label | Meaning | Establishes native app acceptance? |
| --- | --- | --- |
| `browser-dom-reference` | Actual browser app, driven by pinned agent-browser | No |
| `bun-native-reference` | Same app/host scenario under Bun with native Skia | No |
| `scriptc-native` | Directly executed scriptc Mach-O using native SDL/Skia | Only after the full checklist |

A successful build, an empty window, the old static Skia primitive comparison,
or browser/Bun screenshots never establish native Glyphs acceptance. Do not
replace the app's factory, data loader, services or renderer with acceptance
implementations. Native input must pass through the native input decoder.

Every run must identify source commit **and actual source file hashes**, compiler
source/ref and built compiler/helper hashes, executable hash, asset inventory
hash, command/arguments, exit status, screenshots and cleanup. Hash assets as
read from disk; also verify the runtime actually loads metadata, SVGs and fonts.
Keep screenshots and profiles in scratch directories, outside the repository.
Read the PNGs before reporting success.

## Reproduce the browser reference

From the checkout, start its production-style development server on an isolated
port, then run the scenario (a fresh browser session is the default):

```sh
python3 dev-server.py 8237
bun scripts/native/scriptc/glyphs-acceptance/browser.mjs \
  --port 8237 --out /private/tmp/glyphs-reference
bun test scripts/native/scriptc/glyphs-acceptance/assets.test.mjs
```

The scenario uses **only `bunx agent-browser`** for browser driving. Its URL
includes `?user=GlyphsAcceptance&saver=0&welcome=0`. It writes `evidence.json`,
`assets.json`, full screenshots and window crops; closes its own session; and
leaves the caller-owned server running. Stop that server with Ctrl-C after the
run. `--session NAME` selects a scoped session; `--keep-open` is for inspection.

The inventory checks all ten real sets (2,490 SVGs at `cf79e333`), both metadata
sidecars, all Noun Project credits and every core font file. Missing/empty files,
invalid SVG/font signatures and malformed required JSON fail. Shipped alternate
Dotto artwork without an emoji mapping is reported in `unmappedEmoji`; the app
intentionally falls back to filenames for those entries.

The browser reference covers initial populated grid/sidebar/status/font,
Noun Project selection/deselection/attribution, color emoji and cursor SVGs,
the debounced `arrow` filter (44 of 877 v2 icons), no matches, clearing,
Home/Right/Left/Down/Up/End and reveal, scrolling/virtualization, real window
resize, UI minimize/taskbar restore, UI close/reopen, and disposal.

The pinned agent-browser 0.38.2 was observed delivering `mouse wheel 540` at
client `(0,0)` even after `mouse move 500 300`. A passive document wheel listener
confirmed the event missed Glyphs. If this happens, the scenario records a
limitation and uses `grid.scrollBy` through agent-browser eval to inspect real
scroll/virtualization behavior. **That does not pass wheel input acceptance.**
Native decoder wheel acceptance remains required.

## Lifecycle contracts

Normal minimize/taskbar restore preserves the app instance, process and state;
the reference checks both identities. Closing the last window retires the
process; reopening creates a fresh factory and resets to all sets. The reference
checks removal and fresh identities separately.

`toolkitApp.hide()` invokes Glyphs' `park()`, but the desktop window host also
marks the window closed and later settles the close. Without a tray/service,
the registry may retire that process. Its later `openApp()` is not same-instance
unpark. Test same-instance hide/show and tile resource release as a separate
toolkit lifecycle contract, before retirement, using the real factory. Do not
change native lifecycle policy to preserve a stale view comment.

Tile clicks select/deselect and update details. There is **no click-to-copy
action in the current implementation**, despite older manifest/help comments.

## Native run collection

Build/run interfaces belong to `scripts/native/scriptc/glyphs/`. Once the host
provides an executable and generic input/checkpoint hooks, run it directly:

```sh
bun scripts/native/scriptc/glyphs-acceptance/collect.mjs \
  --binary /absolute/path/to/glyphs \
  --source-root /absolute/path/to/host-worktree \
  --asset-root /absolute/path/to/host-worktree \
  --build-manifest /absolute/path/to/build-manifest.json \
  --out /private/tmp/glyphs-native -- --assets=/absolute/path/to/host-worktree --help
```

Replace `--help` with the host's published scenario/capture arguments. This
collector verifies the successful host build's explicit source, binary,
compiler and asset identities before execution. It checks that the command names
the inventoried compiler launcher, entry, configuration and FFI inputs, and that
native archives are inventoried. The compiler can be the pin or an explicitly
recorded experimental checkout; no cache stamp is invented. It validates arm64
Mach-O format, records/hashes non-system dynamic dependencies it can resolve,
marks unresolved dependencies unverified, and saves stdout/stderr and `run.json`.
Dynamic libraries are not a failure of this milestone; packaging comes later.
Process exit zero is labelled
`capture-only`, never `passed`. A timeout/failure remains failed evidence.
The binary runs with its evidence directory as cwd. Pass the host's explicit
absolute asset-root argument; do not make a source-directory cwd hide broken
asset resolution. `--cwd` overrides this for a separately labelled diagnostic.

The host emits schema 1 `build-manifest.json` **only after a successful build**:
`source.{root,commit,files}`, `assets.{root,files}`, `binary.{path,sha256}`,
`compiler.{sourceRoot,sourceCommit,artifacts}`, `command.{executable,argv,cwd}`,
and `inputs.{entry,configuration,ffi,nativeArchives}`. File records contain
`path` and `sha256`. Source/asset paths are relative to their explicit roots;
generated build inputs can use absolute paths. Compiler artifact records identify
`kind: launcher|compiler|llvm-helper|runtime`. Required inventories cannot be
empty, and the full independently inventoried asset list must match. Matching
this record establishes input identity, not completion of app acceptance.

scriptc selects `tsconfig.json` from the entry's directory ancestry and has no
project/config flag. Such configuration records use `implicit: true`: the
collector verifies the nearest selected config and the actual relative/absolute
`extends` chain. Every consumed config still needs a hash. Other ancestors are
not assumed to participate, and entry/FFI/compiler-route checks remain explicit.

## Bun native decoder reference

The host's same shared app runner also runs under Bun with native Skia:

```sh
bun scripts/native/scriptc/glyphs-acceptance/reference.mjs \
  --source-root=/absolute/host-worktree \
  --library=/absolute/libyore-skia.dylib \
  --app=glyphs --out=/private/tmp/glyphs-bun-reference
```

Use `--app=toolkit` for text editing and Apply. The external driver first waits
for observable retained text with a bounded deadline, records a coordinate
baseline, then supplies 16-value SDL envelopes to the real host input decoder.
Nonempty visible image/mask assets must have actual decoded/backing resources;
parsed SVG metadata alone is insufficient. `wait-for-assets` pumps real ticks
and requires a later successful native presentation, recording before/after
frame counts and per-node readiness. The verifier checks that ordered receipt.
It records actual host source hashes before/after, including worker entries and
transitive SDK/shared native files, and requires natural child exit plus cleanup.
Direct hide/show/dispose are separately labelled lifecycle operations. No app
widgets or state are supplied by the acceptance driver. Source changes, absent
checkpoints, clipped text or failed navigation prevent a passing result.

## Completion checklist

- [ ] Interactive scriptc toolkit window: actual text input changes the field;
      actual pointer activates the button; capture the resulting UI.
- [ ] Real Glyphs `create()`/view/lifecycle in one scriptc native window.
- [ ] Strict targeted project excludes DOM **and** webworker libraries,
      including type-only graph edges; no broad workspace migration.
- [ ] Nonempty runtime corpus: sidebar counts, tiles, real monochrome masks,
      color SVGs, fonts, emoji codepoints and Noun Project attribution.
- [ ] Native pointer selection/deselection, filter/debounce/clear/no matches,
      arrows/Home/End with reveal, decoder wheel scroll and resize.
- [ ] Same-instance hide/park/show/unpark releases/recreates realized tiles
      while preserving state; disposal releases app and native resources.
- [ ] Deterministic Bun native reference uses the same source/assets, geometry,
      state and input route. Compare checkpoint geometry/state and PNG pixels
      with scriptc; inspect both captures and report any difference explicitly.
- [ ] Record compiler/source/binary/assets hashes, commands, runtime labels,
      exit/cleanup and exact validation results. Browser/Bun remain references.

Native scriptc acceptance and Bun/scriptc parity remain pending. Reviewed
compiler experiments and Bun screenshots do not establish those milestones.

Measured browser reference on 2026-11-06: all 19 checkpoints passed on
`cf79e333d5fd59d18199333c4457f0eb52f42054` plus the inventoried acceptance
sources. Evidence was saved to `/private/tmp/glyphs-acceptance-reference-9`.
Corpus SHA-256:
`d7de75b5deb5f19c0a9c4aff539d4777f15eb7f5677db4537c224cb72fbe33bc`.
Minimize/restore retained instance and process-signal identity; close aborted
that signal and removed the process/windows; reopen created fresh identities.
The 740×600 resized and restored screenshots were byte-identical
(`dfcb6b4ff91d5003da60b15b40250c10eef0d76a527b99ad9107862b0a777f12`).
Initial, attribution, emoji, filtered, resized, restored and reopened PNGs were
visually inspected. These are browser results, with the wheel limitation above.

The first independent Bun native decoder run is recorded at
`/private/tmp/glyphs-bun-acceptance-20261106-2`. Both toolkit and Glyphs exited
naturally with empty stderr and clean shutdown, against unchanged host source
digest `10b687e55b740b72cd84383e6d370b1d3aca8a59d2aa247d097747a00c48ffa4`.
Toolkit editing and Apply passed. Glyphs filter/clear, wheel offset 544, resize
740×600, explicit park/unpark, decoder close and disposal were observed.
Right/End failed after filtering because the text field retained its editing
target. Status fragments were retained but stacked/clipped below the bar.
Those discrepancies remain failures until corrected captures pass the assertions;
additional prepared color-set/navigation checks were not executed in that run.

Expanded Bun reference against host `fb0edd1dd0f479f9ca702d9d0c913ac6b05967c4`
and unchanged source digest `685a9e0c75dfe5a735d6d2688997281b7331f65ab5e10fd01506a63911e8fad1`
is recorded at `/private/tmp/glyphs-bun-expanded-20261106-1-{toolkit,glyphs}`.
Toolkit passed all four checks. Glyphs passed all 35 retained-state checks after
correcting the single-line oracle to allow a taller emoji on the same line.
`reviewed-verification.json` preserves the original 34/35 result and hashes the
corrected verifier. The overall run **remains failed**: its initial PNG contains
blank masks despite loaded metadata. A new initial capture must wait for actual
asset backing and a subsequent successful presentation. Other PNGs confirmed
real attribution, color sets, navigation/reveal and full status text.

A fresh run with acceptance `f7a898ec4` and frozen host
`0896a937c21e7016ae40ab652374151a98ad3b88` passed **52/52 Bun reference checks**:
`/private/tmp/glyphs-bun-backed-20261106-1/reference-evidence.json`.
The host source stayed unchanged at digest
`3a4302175dbbb31f9d15e1a51b03b7c7e19bf7aa898ec52331694e5bf16d29ce`;
both child runs exited naturally with code 0 and no signal. Initial readiness
confirmed 156 backed visible assets, then native presentation advanced 3→4;
the captured frame count was 5. The actual initial PNG contains the full grid.
Baseline and initial PNGs are byte-identical, SHA-256
`8f153d7822d43f3348372a4e920f048ed4bf628adf4ff0359c39d31f06fd84a6`.
Initial, attribution, emoji, filtered, End and resized captures were inspected.
The previous blank capture remains a failed run. Scriptc execution/parity and
the full repository test suite remain pending; this result is Bun reference only.

After narrowing focus release to active editors, the unchanged scenario again
passed **52/52** against `2aa33fd083fb2f15944c5c6f7b449b7844f1c8f1`, source digest
`b8271ddf40fe1cce43d50c1ab37aea7c48d60269101f31a39de33c8c90fc798d`.
Evidence: `/private/tmp/glyphs-bun-final-focus-20261106-1/reference-evidence.json`.
Both child runs exited naturally with code 0; source hashes stayed unchanged.
The inspected initial and End PNGs are byte-identical to the earlier passing
run. This preserves the historical 0896 result and validates the revised focus
source; it does not establish scriptc execution or parity.

Before any later push, all four repository gates remain required:
`bun run lint`, `bun run format:check`,
`TYPECHECK_CONCURRENCY=1 bun run typecheck`, and `bun run test --parallel=1`.
