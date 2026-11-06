# Single native toolkit application

The shared host owns a real SDL/Metal Skia peer, `UiEnvironment`,
`DesktopWindowSystem`, ordinary `toolkitApp` lifecycle, core font files,
checkout SVG/image reads, SQLite preference records, scheduler, clipboard,
and the shared native input decoder. Plain text editing uses the real bidi
service in a `node:worker_threads` child. The toolkit and Glyphs composition
roots import their actual factories separately; runtime selection and lazy
imports do not isolate compilation graphs.

Build outside the checkout, using the repository-pinned compiler by default:
The output directory must be empty; a failed attempt requires a fresh directory.

```sh
node scripts/native/scriptc/glyphs/build.mjs /private/tmp/yore-toolkit --app=toolkit
node scripts/native/scriptc/glyphs/build.mjs /private/tmp/yore-glyphs
```

`SCRIPTC=/absolute/scriptc-cli` selects an explicitly identified experimental
compiler without changing the repository pin. The builder reuses the verified
Skia/SDL static probe, compiles the real FFI/SQLite shims, and records source,
asset, compiler/runtime/helper, native archive and executable identities in
`build-manifest.json` **only after a successful compile**. The nearest
`tsconfig.json` excludes both DOM and webworker libraries. A failed build has
`scriptc.log`, `build-source.json`, and `graph.json`; it has no acceptance
manifest or successful executable claim.

Run a successfully built binary with an explicit checkout asset root:

```sh
/private/tmp/yore-glyphs/glyphs --assets=/absolute/pc --profile=/private/tmp/glyphs-profile
```

The Bun native reference uses the same host and factory. It is reference
rendering, not scriptc acceptance:

```sh
bun scripts/native/scriptc/glyphs/toolkit.bun.ts --library=/absolute/libyore-skia.dylib --assets=/absolute/pc --frames=30 --capture=/private/tmp/toolkit.png --snapshot=/private/tmp/toolkit.json
bun scripts/native/scriptc/glyphs/main.bun.ts --library=/absolute/libyore-skia.dylib --assets=/absolute/pc --frames=30 --capture=/private/tmp/glyphs.png --snapshot=/private/tmp/glyphs.json
```

The library is built with `scripts/native/build-skia-ffi.mjs` against the
verified `vendor/skia/manifest.json` cache and SDL 3.4.16. The actual macOS
window requires access to the display; no headless/browser rendering replaces
it. Unsupported semantic minimize/maximize/collapse controls are not advertised;
the OS chrome owns the native peer. Closing the sole semantic window retires
the actual factory and stops the native loop. External HTTP(S) links use
`/usr/bin/open`; actual OS browser opening is not exercised by automated tests.

For deterministic acceptance, `--scenario=/absolute/scenario.json` accepts:

```json
{"steps":[
  {"type":"wait-for-text","text":"2490 icons","maxFrames":120},
  {"type":"wait-for-assets","maxFrames":120},
  {"type":"input","values":[2,0,180,90,0,0,0,0,0,0,0,0,0,0,0,0],"text":""},
  {"type":"wait","frames":2},
  {"type":"checkpoint","image":"/private/tmp/initial.png","snapshot":"/private/tmp/initial.json"}
]}
```

Other operations are `resize` (`width`, `height`), `hide`, `show`, and
`dispose`. Input is explicitly labelled **synthetic SDL decoder input**: the
16-number SDL envelope and text go through the same decoder/routing/widget
path as physical SDL events. Direct lifecycle commands are recorded separately.
No app assertions, tile seeding, or semantic widget commands live in the host.
Snapshots expose the generic retained tree, geometry, focused node, editing
target, scroll offsets, and actual scroller client viewport. The independent
acceptance runner owns corpus/model/painted-bounds/navigation assertions.
`wait-for-assets` requires nonempty visible viewport-clipped assets with actual
mask backing or decoded images, then a new successful native presentation and
a backing recheck. It fails at its frame deadline on unresolved/failed assets.
Snapshots expose these per-node asset states and the successful presentation count.

## Current verified limit

Bun native reference runs render the interactive toolkit and real Glyphs
factory/assets, including decoder text edits and Apply, filtering, tile
selection, keyboard navigation/reveal, scrolling, resize, hide/show and cleanup.
These results do not establish a scriptc executable. The pinned compiler
`dbfc88bf8d66b1600626bd6ba54711f01ef7c338` reaches a forwarded-tuple lowering
crash. Reviewed experimental compiler `3b2df0436a1bda41b494cee387cd53faf2551fe0`
(base `c086eff8`, ABI 52, three tuple fixes) builds the static Skia primitive
probe but both true toolkit-only and Glyphs hosts hit `probed fn-adapter return
stopped coercing`. No successful whole-app native binary or build manifest has
been produced. Compiler snapshots and the default pin are not modified here.
