# Native Teapot GPU interoperability prototype

This is an **opt-in experiment**, not normal native Teapot admission or a complete
WebGL implementation. Browser Teapot and the prototype use the same tessellation,
shaders, matrices, draw calls and toolkit view. The experiment runs the normal
shared desktop, then mounts that view in a semantic window.

The path is Bun worker → Bun FFI → ANGLE OpenGL ES → Metal texture → native Skia
image → existing Metal desktop presentation. Neither Node FFI nor a Node runtime
is involved. No application-specific code lives in the graphics backend.

## Run on the qualified macOS arm64 machine

Start in the checkout containing this change. Install its normal dependencies
with `bun install --frozen-lockfile`. Set the following paths deliberately; native
sources, archives and dylibs remain outside the checkout:

```sh
# An external ANGLE checkout at the exact revision below, with no modifications.
ANGLE_SOURCE=/absolute/path/to/angle
# Directory containing the two qualified Chromium ANGLE dylibs, described below.
ANGLE_LIBRARIES=/absolute/path/to/chrome-headless-shell-mac-arm64

bun scripts/native/build-skia-ffi.mjs \
  --cache "$HOME/Library/Caches/Yore Native/skia" \
  --sdl "$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install" \
  --output /private/tmp/yore-angle-ffi \
  --angle-source "$ANGLE_SOURCE"

bun scripts/native/teapot-prototype.ts \
  --library /private/tmp/yore-angle-ffi/libyore-skia.dylib \
  --angle "$ANGLE_LIBRARIES" \
  --profile /private/tmp/yore-angle-profile \
  --frames 600
```

The finite run opens the real shared desktop, renders 600 submitted frames and
awaits worker and desktop cleanup. Drag the teapot to orbit; resize its window.
Use a larger frame count for a longer interactive session. Closing either the
Teapot or outer window ends the experiment. The profile is disposable test data;
the harness disables welcome windows in that explicitly supplied profile.

`--exercise` additionally routes a synthetic pointer drag through the retained
widget renderer and resizes through the semantic window API. It is an integration
check, **not physical HID evidence**. `--screenshot /absolute/path.png` requests one
explicit diagnostic readback at the end. Ordinary frame transport never reads
pixels. The normal `native:desktop` launcher and catalog capability admission are
unchanged.

## Dependency provenance

`sdk/platform/native/webgl/manifest.json` records the tested **Chromium
151.0.7922.34**, its DEPS ANGLE revision
`6dab7c7e742b528fd52233d3cc926e61b1e7d70d`, and both dylib SHA-256 values. The worker
verifies both libraries before loading them. The optional build checks the exact
clean ANGLE source revision before using its headers. The existing Skia build
verifies its pinned sources and archives and records the additional bridge inputs
in the external FFI manifest.

The qualified binaries were already installed by the repository's browser tooling,
under `~/Library/Caches/ms-playwright/chromium_headless_shell-1234/` on the test
machine. This path is **not automatic discovery** and another browser installation
is not interchangeable. Supply the containing directory explicitly; a different
hash fails. There are no runtime downloads and no ANGLE binaries or upstream source
copies committed here. ANGLE is BSD-licensed; consult its source `LICENSE` and
Chromium's distribution notices before any redistribution.

This deliberately does not provide a production ANGLE source-build/package recipe.
Replacing the borrowed, versioned browser distribution with reproducible standalone
artifacts is required before enabling normal native WebGL admission. Existing native
setup remains documented in `native-desktop-manual.md`.

## Ownership and synchronization

The worker owns the EGL context, GL objects and four-sample color/depth render
attachments. The Metal device is queried from ANGLE, rather than assumed. Each
frame resolves into a fresh private Metal texture. `glFinish()` waits **on the
worker** before its opaque receipt is published. Skia checks device identity and
borrows the texture; its release callback retains the exact frame until GPU use
ends. JS image deletion alone is not treated as GPU completion.

The main-thread Skia handle registry is never touched by a worker. The separate
bridge registry checks context thread ownership and rejects stale or duplicate
frame receipts. Contexts, unconsumed receipts, retained frames and pixel dimensions
have explicit bounds. Worker cleanup destroys its context; an already published
texture remains usable until its independent Skia owner releases it.

The prototype driver permits one draw request at a time and requests the next frame
after desktop **submission**, not a timer. That is not physical presentation
measurement or the complete visibility/occlusion-aware worker-canvas protocol.
Shared-event pipelining could replace the worker's finish wait later; it is not
claimed here. The API in `context.ts` is an explicitly used GLES subset, not a
complete WebGL object model.

## Shared layout correction

The experiment exposed a real backend mismatch: DOM `fill` maps to `100%`, while
the Yoga adapter mapped it to `stretch`. A fill-height child of a definite-height
column consequently had zero height. The Yoga adapter now uses the shared
percentage contract. Its regression covers both flex axes and subsequent resize.
No Teapot-only dimensions or native-only view were added.

## Verification

```sh
bun test sdk/platform/renderer/skia-canvas.test.ts \
  sdk/platform/renderer/yoga-layout.test.ts sdk/platform/renderer/scene-layout.test.ts

YORE_ANGLE_SKIA_LIBRARY=/private/tmp/yore-angle-ffi/libyore-skia.dylib \
YORE_ANGLE_DIRECTORY="$ANGLE_LIBRARIES" YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/teapot-prototype.test.ts

bun run lint
bun run format:check
bun run typecheck
bun run test
```

Without the explicit ANGLE paths and GPU flag, the GPU test skips. A skip is not
native evidence. The exercised GPU regression checks the real shared Teapot draw,
resize, invalid dimensions, main-thread context rejection, consumed receipt
rejection, texture survival after worker/context retirement, exact repeated-frame
pixels and zero tracked resources after awaited shutdown.

Browser comparison used repository-pinned `bunx agent-browser`, production
`dev-server.py` servers and revision `1fb59acb9` as the reference. Both desktops
opened with `?user=TeapotTest&saver=0&welcome=0`. A diagnostic Worker wrapper held
the real Teapot worker at its initial display-paced frame; the complete 480×400
Teapot window was pixel-identical before and after renderer extraction. Actual
browser pointer dragging and semantic resizing were then exercised and inspected.
The native shared-desktop exercise passed orbit and resize and exited naturally
with zero tracked Skia/ANGLE resources. Screenshots belong in the accompanying PR.

## Work still required

- Production ANGLE acquisition, source-build provenance, packaging and notices.
- A general host-owned worker-canvas realization using the existing transfer,
  commit and frame-due contracts, including hidden/occluded windows and mirrors.
- Full worker failure/termination recovery, admission rollback and context loss.
- Shared-event GPU synchronization and reuse/backpressure performance assessment.
- WebGL validation, extensions and API coverage beyond this deliberately small
  GLES caller, with cross-host conformance and additional applications.
- Physical OS input and quiet-machine presentation/performance evidence.

These remain open under epic #1264. A spinning teapot proves the GPU interoperability
path; it does not establish native engine or whole-app-catalog parity.

## Recorded validation — 2026-10-06

After integration with main `7d23ea181`, lint, formatting and configured typecheck
passed. The real Metal regression passed 26 assertions; a fresh-profile 60-frame
shared-desktop run verified orbit and resize, reported zero tracked native and
ANGLE resources, and exited naturally. The focused canvas/layout suite passed
41 tests / 283 assertions.

The final configured suite reported **9,750 passed, 46 skipped, one failed**: the
existing Wren bindings worker-import startup exceeded its unchanged 100 ms limit.
The earlier unchanged reference `1fb59acb9` reproduced that same timing failure
(9,744 passed, 46 skipped, one failed). The focused Wren file passed all 585 tests.
This is baseline/load evidence, not a green aggregate gate; no timing limit or
CI setting was changed. Browser initial-frame comparison remained pixel-identical
after the shared motion extraction. Native orbit evidence is retained synthetic
input, not an OS HID acceptance claim.
