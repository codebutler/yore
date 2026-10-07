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
ANGLE_CACHE="$HOME/Library/Caches/Yore Native/angle"
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$ANGLE_CACHE" --fetch --build

bun scripts/native/build-skia-ffi.mjs \
  --cache "$HOME/Library/Caches/Yore Native/skia" \
  --sdl "$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install" \
  --output /private/tmp/yore-angle-ffi \
  --angle-source "$ANGLE_CACHE/angle"

bun scripts/native/teapot-prototype.ts \
  --library /private/tmp/yore-angle-ffi/libyore-skia.dylib \
  --angle-cache "$ANGLE_CACHE" \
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

[`vendor/angle/manifest.json`](../vendor/angle/manifest.json) pins ANGLE
`6dab7c7e742b528fd52233d3cc926e61b1e7d70d`, its standalone build dependencies,
GN and Clang archives. The source-built Metal libraries replace the Chromium
binaries used for the initial experiment. No browser installation is required.

See [`vendor/angle/SOURCE.md`](../vendor/angle/SOURCE.md) for prerequisites,
offline rebuild/verification, failure recovery, exact provenance, and license
scope. The worker verifies the local build manifest and both dylib hashes before
loading. The FFI build checks the exact clean ANGLE source revision and the
existing verified Skia archives. No runtime downloads occur. Native sources,
tools and binaries remain in the external cache.

This completes the experiment's standalone dependency recipe, not normal app
admission, a complete WebGL API, or signed release packaging. Existing desktop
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
YORE_ANGLE_CACHE="$ANGLE_CACHE" YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/teapot-prototype.test.ts

bun run lint
bun run format:check
bun run typecheck
bun run test
bun run test:renderer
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

- Distributable ANGLE packaging and complete release notices (source-build acquisition is now implemented).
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

## Standalone ANGLE follow-up — 2026-10-06

The checked-in recipe now builds the same ANGLE source revision with the pinned
Chromium Clang/GN packages and the installed Xcode Metal compiler. The qualified
run compiled 460 Ninja actions in an isolated external cache, followed by a
no-op rebuild and offline source/tool/artifact verification. Source checkouts
were seeded from the exact fetched revisions; this is not a clean-machine
packaging claim. Acquisition and refusal to overwrite modified/interrupted
checkouts also have local Git-fixture regressions.

The source-built-library GPU test passed all 26 assertions. A fresh-profile,
60-frame shared-desktop run passed orbit and resize, reported zero native/ANGLE
resources, and exited naturally. Its full screenshot was inspected. Browser app
sources and behavior are unchanged by this dependency follow-up; the earlier
reference comparison remains applicable.

The initial source-build follow-up's full configured suite passed 9,750 tests,
with 46 optional skips and the same Wren all-module startup assertion failing
at 251 ms against its unchanged 100 ms budget. The isolated file also exceeded
that budget at 216 ms (584 other tests passed). No timing limit was changed.
The new recipe regressions are now included explicitly in the configured test
gate, rather than only being run by hand. Final-head results are recorded in PR
#1470.
