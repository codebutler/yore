# Native Skia build foundation

Source: https://skia.googlesource.com/skia.git at
`e2def78fa232884d4aedcf3ad92d4a0dd673b898` (m153), the same source as the
repository's CanvasKit 0.42.0 build. `manifest.json` pins all 15 selected native
dependencies, GN, source patch outputs and build arguments. `native.gn` enables
Ganesh Metal, paragraph/shaping, ICU, FreeType/WOFF2, image codecs, SVG and Skottie.
The existing `vendor/canvaskit/patches/css-line-height.patch` is verified and
applied to this exact source. Browser artifacts are unchanged.

## Rebuild and verify

Requires macOS arm64, Xcode command-line tools, Python 3, Git, Ninja and Bun.
Use an explicit external cache, never a directory under this checkout:

```sh
# First acquisition only; explicit build-time network access.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build --fetch
# Subsequent offline rebuild; missing dependencies are errors.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build
# Offline source and artifact integrity verification, no compilation or fetching.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache
# Optional historical maintained-binding proof, not used by the Bun FFI host.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build --bindings-proof
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --bindings-proof
# Link the production Bun FFI C ABI against the verified native-only archives.
bun scripts/native/build-skia-ffi.mjs --cache /path/to/native-cache --sdl /path/to/SDL-install
```

The recipe uses upstream `tools/git-sync-deps`, GN and Ninja. Unicode data is
sparsely checked out from the official mirror at the same pinned commit; only
the 18 files consumed by libgrapheme are downloaded. No Dawn, ANGLE, Emscripten,
React UI runtime, or alternate graphics implementation is built.

Default outputs are only `skia/out/NativeMetal/*.a` inside the cache. The
explicit `--bindings-proof` option additionally builds `bindings/libnode-api-jsi.a`,
`bindings/libreact-native-skia.a` and the linked `JsiSkApi` check; their evidence
is written separately to `verified-bindings-manifest.json`. Existing proof
sources and artifacts are retained. The Bun FFI host does not load them.

The native-only `verified-manifest.json`
records hashes, exact source manifests, arguments, compiler/SDK versions and
archive sizes. Toolchain versions are recorded, not silently assumed to yield
byte-identical outputs across Xcode releases. Sources remain in the cache so
headers and libraries cannot accidentally come from different Skia revisions.
Upstream dependency licenses remain alongside those source checkouts; a future
packager must include them when redistributing linked code.

No native binaries are committed or copied into the app in this foundation.
The Bun FFI host consumes the local native library, with zero runtime downloads.
The source checkout remains the development app source. No launch behavior is
changed here.

## Evidence and limits

The exact Skia revision plus CSS patch compiled and linked the maintained
RNSkia `JsiSkApi`. Separate scratch proofs presented real Skia Metal surfaces
through SDL3, including Bun + node-api-jsi + JsiSkApi in one process, without
per-frame CPU readback. These establish feasibility, not complete desktop
integration or an application latency improvement.

RNSkia's upstream submodule expects m154 (`9f9e6beb…`); this deliberately keeps
the existing browser m153 pin. Header/link and exercised operation checks passed;
untested operations are not promised compatible. See the binding SOURCE files
for text policy and unresolved lifecycle/API gaps. Production host integration,
GPU surface ownership, events, scheduling and teardown remain separate work.
