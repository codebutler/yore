# Maintained direct Skia API sources

Source: https://github.com/Shopify/react-native-skia at
`8f4b85c26dddeac174d961a53ba7127189b840c7`.
`manifest.json` pins original files by Git blob and SHA256, plus patch outputs.
Selected C++ bindings, web factories, types and their declaration dependencies
are retained under `upstream/`. React components, platform UI packages and
React/Reanimated runtimes are not bundled or installed.

Native consumers use the actual C++ `RNSkia::JsiSkApi` via node-api-jsi. Browser
consumers import `JsiSkApi` and maintained enum values from
`./react-native-skia.mjs`, passing the existing local CanvasKit instance.
`react-native-skia.d.mts` supplies the same direct API types. There is no new
drawing facade, runtime engine loader or remote CanvasKit fetch.

## Rebuild

```sh
# Offline integrity check.
bun scripts/native/vendor-skia-sources.mjs
# Explicit first-time build-source acquisition and regenerated web artifacts.
bun scripts/native/vendor-skia-sources.mjs --refresh --cache /path/to/source-cache --fetch
# Rebuild the web factory and declarations from checked-in sources, offline.
bun vendor/react-native-skia/build.mjs
# Native static binding archives, alongside their exact Skia headers/library.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build
```

This is a source build, so it intentionally has no generic `build.json` that
could overwrite the patched result from an npm package. `entry.mjs` re-exports
maintained modules directly. `generated.json` records output hashes and build
tool versions. Never hand-edit generated sources, declarations or bundle files.
Application runtime imports must use the bundled `.mjs`, not upstream TS.

## Declaration provenance

The real Recorder interface references RNSkia DOM/animation types, ReactNode
and Reanimated SharedValue. Those are retained accurately, without runtime UI
dependencies or placeholder declarations:

- `@types/react@19.0.0` and `csstype@3.1.3` declarations and licenses are pinned
  by npm archive integrity plus selected-file SHA256.
- The exact self-contained `SharedValue` interface is mechanically extracted
  from `react-native-reanimated@4.3.1/src/commonTypes.ts`; the original source,
  package provenance and MIT license are retained in `type-dependencies/`.
- TypeScript 6 emits the maintained type closure with `strict: true`,
  `skipLibCheck: false` and no stub declarations. Generated imports are relocated
  to explicit local declaration targets. The factory's annotated signature is
  checked before its declaration is generated.
- The local CanvasKit declarations are copied from the verified existing
  CanvasKit artifact. Their old `@webgpu/types` reference is removed in the
  generated copy because TypeScript 6+ `lib.dom` already supplies real WebGPU
  declarations; loading both conflicts. The original artifact is untouched.

The complete public declaration entry checks without custom consumer paths.
This does not claim a green check of every upstream web implementation file's
Jest/Node test-environment globals. No `ts-nocheck` or weaker repo gates are used.

## Text patch and compatibility boundary

`patches/text-parity.patch` (12 files) adds CSS line-height, rounding policy,
font variations/families, baseline/missing-glyph queries, rectangle styles and
builder disposal parity. A C++ constructor policy opts into ICU and supplied
fonts; the default upstream policy remains available. Native shared text must
use the empty FreeType font manager and supplied fonts, not system fallback.

The patch replayed byte-for-byte and passed native syntax in both policies,
nine native/web metric cases, six matched CPU-raster cases with exact RGBA,
and 72 stale-builder operations after repeated disposal on both APIs. These
are CPU text controls, not a browser-host or Metal text-parity claim.

Upstream RNSkia expects Skia m154; this foundation deliberately pairs it with
the browser's existing m153 `e2def78…` plus CSS patch. Full API compile/link and
exercised scratch GPU calls passed, not every operation. The separate graphics
patch is not included. Float-color, image metadata/byte-span and gradient
parity investigation remains separate, as do surface storage alignment,
GPU wrapper ownership/GC, resize/presentation identity, callback lifetime,
initialization rollback and uncaught-exit handling. No production renderer or
host imports this foundation yet.
