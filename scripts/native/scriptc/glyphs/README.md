# Native Glyphs on Apple Silicon

## Reproduce the packaged app build

The standalone launcher uses the YoreOS installed-app registry. The build selects an app by ID and embeds its files. Glyphs contributes its existing TypeScript manifest and Calc contributes the shipped `apps/calc/calc.wap`. At runtime both go through the ordinary `/Apps` provider and `openApp(id)`. The pinned ScriptC build still stops during compilation.

Prepare the static renderer and Yoga profiles using the [Calc build instructions](../calc/README.md). Run either command from the Yore checkout. For Wrench apps, first build the [Wasmtime static library](../probes/wasmtime/README.md) and set `YORE_NATIVE_ROOT` to the directory containing `yore-native-target/release/libyore_native.a`.

```sh
bun scripts/native/scriptc/standalone/build-app.ts glyphs "$work/skia/renderer.ffi.json" "$work/glyphs-app" "$work/yoga/ffi.json"
bun scripts/native/scriptc/standalone/build-app.ts calc "$work/skia/renderer.ffi.json" "$work/calc-wap" "$work/yoga/ffi.json"
```

The build writes the executable to the output directory under the app ID when compilation succeeds. The existing `glyphs/build-standalone.ts` command invokes the same builder. The earlier standalone Calc command still builds the TypeScript reference application.

The desktop runtime owns discovery, windows, filesystem access, and shutdown. Native manifest factories currently run in the desktop realm. A Wrench app runs its VM in a worker and sends service requests and widget updates across the existing worker protocol. The package's module imports are local to the host. The launch request carries an app ID, which allows the supervisor to choose a process-backed implementation later.

Run `bun test scripts/native/scriptc/standalone/session.test.ts` for the host integration check. It loads each generated package into a fresh desktop and exercises window ownership, Calc arithmetic, and quit. The graphical Bun reference also supports searching Icons v2 for `arrow` in Glyphs.

## Native reference and compiler probes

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

**2026-12-05, pin `097fcb60f0`.** `build-app.ts glyphs` through the pinned
toolchain (`toolchain.mjs`, 12 GiB compiler heap), with the Skia and Yoga
profiles from `skia/prove.mjs` and `probes/yoga-layout/build.mjs`, stops in
288 s at a 4.85 GB peak with two errors:

- `sdk/gui/internal/widgets/table.ts`: SC1090, "private instance methods
  accessed before their brand is initialized during construction". Table's
  overrides that `Widget`'s constructor calls reach `#reconcile()`, guarded by
  `#windowing in this`. The fork now models this for private fields
  (codebutler/scriptc#8) but not for private methods.
- `sdk/system/apps/internal/app-runtime.ts`: SC2009 on `WindowManifest.body`,
  a union of a promise, a function and widget data. The maybe-promise union
  rule refuses a function arm beside a promise.

Both are only the first wave. In a scratch tree with them dodged, the same
build gets into lowering and reports 177 errors (about 128 without the
"inherits the blocker" cascades) in 494 s at 5.1 GB. They span dozens of
unrelated features: generic recursive unions (`split-tree.ts`, which fails on
upstream ScriptC too), spread arguments, `Map` values of some class types,
`Object.freeze` of an aliased value, `Reflect.deleteProperty`, locale-taking
`Date` methods, circular imports, a `Proxy` with typed traps, and more. No
ScriptC executable of Glyphs exists yet.

### Earlier attempts


Bun native reference runs render the interactive toolkit and real Glyphs
factory/assets, including decoder text edits and Apply, filtering, tile
selection, keyboard navigation/reveal, scrolling, resize, hide/show and cleanup.
These results do not establish a scriptc executable. The pinned compiler
`dbfc88bf8d66b1600626bd6ba54711f01ef7c338` reaches a forwarded-tuple lowering
crash. Reviewed experimental compiler `3b2df0436a1bda41b494cee387cd53faf2551fe0`
(base `c086eff8`, ABI 52, three tuple fixes) builds the static Skia primitive
probe but both true toolkit-only and Glyphs hosts hit `probed fn-adapter return
stopped coercing`.

The next reviewed immutable compiler, `42467d50347e2b9b1dd8eb41fe3fe98d1472f677`
(Node 24.22.1, LLVM 22.1.8, ABI 52), removes that crash. A real toolkit build
on source `370a85b9b` reaches 579 compile diagnostics without an internal compiler
error: 346 SC1090, 148 SC2004, 40 SC2020 and 45 other diagnostics, including
cascades. Its selected graph has 407 runtime modules / 612 including type-only
imports, with no Glyphs, Wren or full app registry. Refusals include text-control
override signatures, optional forwarded tuples, window facade shapes and
unsupported standard-library operations. No toolkit executable or success
manifest was produced. The measured attempt is recorded at
`/private/tmp/scriptc-glyphs-host/toolkit-42467-370a85b9b/attempt.json`, alongside
the source inventory, graph, exact FFI input and full diagnostic log.

The root typecheck does not include the native scripts entry. A separate
toolkit-plus-bidi check against the selected compiler ambients still reports 26
SDK ambient discrepancies; native build preflight remains a separate check.
Compiler snapshots and the default pin are not modified here. No successful
whole-app scriptc binary or build manifest has been produced.
