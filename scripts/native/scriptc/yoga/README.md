# Native Yoga adapter experiment

This adapter executes the **existing shared `EngineLayoutBox` policy** through
static Yoga C APIs. It is private native infrastructure, not a new widget API or
an alternate layout algorithm. The browser `SceneLayout` and the native scene probe compose the same `EngineSceneLayout` with separate engine providers. The native desktop still needs composition work before this becomes its layout engine.

The source and grid patch are exactly those pinned by `vendor/yoga/manifest.json`.
`values.ts` is the scalar enum subset used by the core; the normal test suite
compares it with the vendored Wasm module. `ffi.json` declares static bindings and
a call-lifetime measurement callback. A build supplies its own fresh archives;
there are no checked-in native binaries or host-specific library paths.

## Reproduce

On macOS arm64, provide the existing scriptc CLI, LLVM 22.1.8 binaries and the
source archive accepted by `vendor/yoga/build.sh`. This runner does not download
or promote a compiler, change the vendor, or fetch a dependency.

```sh
export SCRIPTC=/path/to/scriptc-cli
export LLVM_BIN=/path/to/llvm-22.1.8/bin
export YOGA_SOURCE_ARCHIVE=/path/to/yoga-f42d532.tar.gz
bun scripts/native/scriptc/probes/yoga-layout/build.mjs /outside/repo/yoga-plain
bun scripts/native/scriptc/probes/yoga-layout/build.mjs /outside/repo/yoga-san --sanitize
```

Add `--scene` to either command to also compile and run the real retained-scene layout. It checks row geometry, child reorder, a size patch, grid placement and idempotent disposal against the Wasm reference. This requires an experimental compiler that supports the shared scene graph; it is not a native window or pixel-rendering test.

Each output directory must be empty. The runner verifies the archive, vendor
patch and Wasm bundle hashes, extracts a fresh source tree, applies the patch,
regenerates enums, builds Yoga and the callback bridge, compiles two executables,
and checks their output. It retains each command, exit status, timing, stdout
and stderr. `result.json` is written only after both executables pass. The
capability runner also recognizes the `yoga-layout` probe with these variables
set; choose a fresh output root for it.

The native source needs `-include cfloat` for its existing `FLT_MAX` references.
That build flag avoids editing the pinned source. Exceptions remain enabled in
Yoga and the bridge. `--sanitize` instruments the whole engine, bridge and
scriptc executable with address/undefined-behavior sanitizers. It is not a
LeakSanitizer claim.

`main.ts` and `oracle.ts` run the same scenario through the native and Wasm
adapters. It covers grid sizing, resize, reorder, measurement invalidation,
original thrown-error identity and recovery, intrinsic minimum sizing, mixed
fixed/calculated/fraction tracks, and semantic live-box disposal. `policy.ts`
checks native ownership and mutation/re-entry refusals during measurement.

## Callback and ownership contract

- Every node owns one config. Free the node before its config; premature config
  release throws. Disposal is idempotent, and node access after disposal throws.
- Native handles stay inside the adapter. The module's map roots a node and its
  measure function until disposal. This experiment uses one synchronous thread;
  transferring nodes to workers is not supported.
- A measurement callback is borrowed only during `calculateLayout`. It must be
  pure with respect to Yoga. The adapter refuses node mutation, disposal, config
  release, allocation, and nested layout while that traversal is active.
- The TS trampoline captures the original thrown value before returning through
  FFI. The bridge then throws a private C++ exception through Yoga, catches it
  before returning to scriptc, and restores callback scope. The adapter dirties
  the failed measured node and rethrows the original value. No C++ exception
  crosses a scriptc callback frame.
- Wasm's current bridge can call a measure function twice for undefined-height
  constraints because its cache compares `NaN` with strict equality. Native
  returns width and height together. The scenarios compare geometry, effects
  required by the pure-measurement contract, exception identity and recovery;
  they do **not** claim identical callback counts.

The private contract describes only the shallow grid tracks emitted by the
shared core. Calculated breadths inside arbitrary min/max pairs are refused;
current core output uses scalar min/max pairs. This experiment is not a general
replacement for every API in the vendored Yoga wrapper.

The passing layout executable does not render a desktop, instantiate Calc,
prove native text shaping, or validate the full toolkit import graph. Those
remain separate integration milestones.

## Bun FFI engine (standalone `--bun` apps)

`bun-engine.ts` runs the same adapter policy over `libyore-yoga.dylib` through
Bun's FFI, with its dlopen descriptors read from `ffi.json`. A Bun executable
compiled with `--aot` interprets WebAssembly, so the vendored wasm engine
relays a 1000-node grid out in ~15 ms there and this library in ~0.2 ms.

**Every `--bun` bundle carries it.** `build-app.ts <app> --bun --bundle`
builds the library from this checkout before it compiles the app
(`library.ts`), so a release bundle never silently lays out with wasm:

```sh
# The first build on a machine needs Yoga's pinned source archive once:
curl -fsSL https://codeload.github.com/react/yoga/tar.gz/f42d532527974a4504e644f6836946ad108d4133 \
  -o yoga-f42d532.tar.gz
bun scripts/native/scriptc/standalone/build-app.ts <app> --bun [--aot] <out> \
  --bundle <out>.app --library <libyore-skia.dylib> --yoga-source yoga-f42d532.tar.gz
# Later builds need neither the archive nor a flag:
bun scripts/native/scriptc/standalone/build-app.ts <app> --bun [--aot] <out> \
  --bundle <out>.app --library <libyore-skia.dylib>
```

The route keeps its builds in `~/Library/Caches/Yore Native/yoga`, beside the
Skia, ANGLE and SDL caches: `source/` holds the archive (checked against its
pinned sha256, then kept), and each build lives under a key that hashes
everything it is made from (Yoga revision, archive, grid patch, `bridge.cpp`,
compile flags, compiler). A changed input is a new key and a new build (a few
seconds), so a stale library is never bundled, and worktrees at different
revisions keep their builds side by side. A cached library that no longer
verifies (changed since its build) is said on stderr and rebuilt. Builds are
made in a scratch directory and renamed into place, so concurrent builds do
not see each other's output. Nothing is downloaded: like the SDL and Skia
routes, the source is supplied explicitly. Two builds with the same compiler
give the same bytes.

The library is built on demand rather than committed, as `libyore-skia` is:
it is a macOS arm64 binary that Linux CI can neither build nor verify, the
build needs only Xcode's clang, `python3` and a 2 MB archive, and a committed
binary would go stale with every `bridge.cpp` change. There is no opt-out:
`YORE_YOGA_ENGINE=wasm` lays a bundle out with wasm at launch, which is the
A/B a measurement wants (same bundle, one variable).

`--yoga <libyore-yoga.dylib>` bundles a library of your own instead, built
with `build-dylib.mjs`:

```sh
YOGA_SOURCE_ARCHIVE=/path/to/yoga-f42d532.tar.gz \
  bun scripts/native/scriptc/yoga/build-dylib.mjs /outside/repo/yoga-dylib
YORE_YOGA_LIBRARY=/outside/repo/yoga-dylib/libyore-yoga.dylib \
  bun test scripts/native/scriptc/yoga/bun-engine.test.ts
```

It must match the checkout (`verify-build.ts`: its `manifest.json` names the
Yoga revision, source archive, grid patch, `bridge.cpp` and compile flags this
checkout has, and the library is unchanged since); a stale one is refused
before anything is compiled.

The bundled launcher uses the library in `Contents/Resources/native`
(`YORE_YOGA_LIBRARY` overrides the path, `YORE_YOGA_ENGINE=wasm` forces the
wasm engine, `YORE_YOGA_DEBUG=1` prints which engine it chose). The library
stamps its bridge ABI (`yore_yoga_bridge_abi`, `YORE_YOGA_BRIDGE_ABI` in
`bun-engine.ts`; bump both with any entry-point change): a missing library,
or one without the stamp or with another ABI, is said once on stderr and the
app lays out with wasm Yoga. The build uses Apple's clang: Homebrew LLVM 22's
headers lose `INFINITY`/`FLT_MAX` under `-include cfloat` against the macOS 27
SDK.
