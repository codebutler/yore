# Native Skia for Bun FFI

Source: https://skia.googlesource.com/skia.git at
`e2def78fa232884d4aedcf3ad92d4a0dd673b898` (m153), the same source as the
repository's CanvasKit 0.42.0 build. `manifest.json` pins the native dependencies,
GN, the ordered source patches, the files they produce, and build arguments. Two
of CanvasKit's patches are verified and applied, in order, to this exact source:
`vendor/canvaskit/patches/css-line-height.patch` (see
[the patch notes](../canvaskit/CSS-LINE-HEIGHT-PATCH.md)) and
`vendor/canvaskit/patches/paragraph-cache-unresolved.patch` (SkParagraph's shaping
cache keeps the characters no font resolved; see
[CanvasKit's SOURCE.md](../canvaskit/SOURCE.md)). Browser CanvasKit is rebuilt
from the same patches.

The production native binding is `sdk/platform/native/skia/`: a thin C ABI over
compiled Skia, called by Bun FFI. Ganesh Metal presents directly into the SDL3
window. Native paragraphs use ICU and supplied FreeType fonts. The native host
never loads CanvasKit, a React runtime or a Node-API/JSI adapter. Experimental
binding sources and their build/link/declaration proof tooling are not shipped.

## Build and verify

Requires macOS arm64, Xcode command-line tools, Python 3, Git, Ninja and Bun.
Use an explicit external cache, never a directory under this checkout:

```sh
# First acquisition only; explicit build-time network access.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build --fetch
# Subsequent offline rebuild; missing dependencies are errors.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build
# Offline source/artifact integrity verification; no compilation or fetching.
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache
# Link the Bun FFI C ABI against verified native archives and installed SDL3.
bun scripts/native/build-skia-ffi.mjs --cache /path/to/native-cache --sdl /path/to/SDL-install
```

The recipe uses upstream `tools/git-sync-deps`, GN and Ninja. Source, dependencies
and native libraries stay outside the repository. Runtime performs no downloads.
See [desktop setup](../../docs/native-desktop-manual.md) for SDL and launching
TypeScript/assets directly from the checkout.

`verified-manifest.json` records hashes, exact source manifests, arguments,
compiler/SDK versions and archive sizes. Toolchain versions are recorded, not
assumed to produce identical bytes across Xcode releases. Source headers remain
beside their compiled libraries to prevent revision mismatches. Upstream
licenses remain beside those external sources; distribution must include the
licenses of linked dependencies. No native binaries are committed.

## Current build scope

The GN configuration builds Metal, SkParagraph, ICU, FreeType/WOFF2, image
codecs and Skia's SVG module (`skia_enable_svg`, the `svg` target: rich text's
embedded art, FancyText and Clipart, is SVG drawn with `SkSVGDOM`, its text
shaped with HarfBuzz from the same font provider as paragraphs). It excludes
Skottie and libgrapheme. No separate Unicode data checkout is needed: text uses
the pinned ICU dependency.

The artifact manifest follows the six requested GN targets' transitive static
library closure (23 archives for this configuration). Enabling SVG changed the
arguments hash, so an existing cache rebuilds once (`--build`); the cached
sources are reused. It does not collect every
`.a` in the output directory, so stale archives from earlier configurations
cannot enter the FFI link.

### Updating an existing cache

A cache carrying an older patch set is intentionally rejected by exact
source verification. The offline builder does not reset or rewrite that patched
checkout. For a patch revision change, use a new explicit cache with `--fetch`
and `--build`, or an isolated source checkout prepared from the pinned commit
with the new patch, then run the verifier. Keep unrelated user caches intact.
The line-height update was validated in `/private/tmp/yore-rich-line-metrics-cache`;
its verified FFI output is `/private/tmp/yore-native-rich-direction` for the
subsequent base-direction bridge. These paths are local validation artifacts,
not runtime downloads or shipped binaries.


The reduced dependency manifest and GN arguments intentionally invalidate older
verified manifests. Run the offline `--build` command above, then relink with
`build-skia-ffi.mjs` (or let the desktop launcher rebuild its FFI library after
native dependency verification). Do not edit verification hashes to reuse an
old manifest. Existing source checkouts and unchanged objects can be reused;
unused old archives and external checkouts may remain on disk but are neither
verified dependencies nor linked inputs. No automatic cache deletion occurs.
Moving a cache can trigger additional recompilation because GN embeds absolute
include paths.

The isolated seeded validation rebuilt the 21 affected paragraph/shaper objects
and their two archives, reused 19 unchanged archives, and relinked the actual
FFI library. FFI, text, scene and Brush controls passed against that library.
This is incremental-build evidence, not a claim of a fresh clean build or a new
GPU latency measurement.
