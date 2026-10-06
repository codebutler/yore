# Native window movement and effects

Follow-up to epic [#1264](https://github.com/codebutler/pc/issues/1264), based on
`81bf56e5c`. Scope: window effects and workspace cube; ambient Cyber FX excluded.
Vendor trees and `sdk/platform/vendors/` are unchanged.

## Implementation and ownership

- Shared window gestures bind drag clamping, grid snapping and group wobble for
  both renderers. Retained resize routes through the same geometry calculation
  as DOM resize, with content limits, body aspect and vertical-only policy.
- Effect calls identify semantic frame IDs. Browser handles stay inside the DOM
  adapter. Geometry persistence overrides belong to semantic windows.
- Dissolve styles, particle seeds/noise, genie geometry, wobble physics and cube
  projection are shared. DOM executes WebGL; native executes Skia GPU meshes
  through the existing Bun FFI library. Native snapshots remain GPU images.
- Mesh programs belong to the effect host; captures, shader children and buffers
  are explicitly released. A close effect can outlive its removed window, while
  sheet/morph operations reject retired trees. Replacement cancels the exact old
  operation. Minimized captures survive until restore or root retirement.
- Maximize/restore/snap interpolate live layout, rather than stretching text in a
  bitmap. Sheets move their parent through the existing shared glue policy.
- Workspace membership and off-desktop visibility use semantic windows. The cube
  captures the actual common desktop, including icons, wallpaper and taskbar.
- Before the native host's first paint, effects report unavailable so startup
  cannot wait for an animation before the render pump exists.
- Metal timing receipts distinguish a callback reporting a dropped frame (zero
  timestamp) from an outstanding callback. Dropped receipts are retired without
  claiming physical presentation. `YORE_SKIA_PRESENTATION_TRACE=1` enables counters.

## Reproduction

Build the current FFI with the pinned external dependencies described in
[native-desktop-manual.md](./native-desktop-manual.md). Existing verified caches
are reusable; the new mesh symbols require relinking the FFI library.

```sh
bun scripts/native/build-skia-ffi.mjs --cache "$HOME/Library/Caches/Yore Native/skia" \
  --sdl "$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install"
bun run native:desktop --profile /absolute/path/to/disposable-profile
```

Open Brush, drag its titlebar, resize its lower-right grip, minimize/restore from
its task button, and switch desktops through the pager. Window effects use the
same preferences and animation speed as the browser. Settings selects the close
and reveal styles. Closing a disposable unmodified window exercises its chosen
close effect without a document-save prompt.

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test sdk/platform/renderer/skia-window-resize.test.ts
YORE_SKIA_FFI_LIBRARY=/absolute/path/to/libyore-skia.dylib YORE_SKIA_GPU_TESTS=1 \
  bun test sdk/platform/native/skia/ffi.test.ts \
    sdk/platform/native/skia/effect-mesh.test.ts scripts/native/window-effects.test.ts
```

Native GPU tests need macOS GUI access. An unset library/GPU flag skips them;
that is not native acceptance. They cover actual mesh compilation/drawing for
all five dissolve styles, sustained presentation, genie/restore, morph, wobble
settling, cube steps/cancellation, replacement, sheet callback reentrancy and
zero tracked resources after teardown.

Browser reference comparison uses repository-pinned agent-browser:

```sh
bun run visual:shell:compare -- --before-url http://localhost:8208/ \
  --after-url http://localhost:8207/ --out /absolute/scratch/comparison \
  --apps calc,brush --scenes apps
```

## Evidence and limits

- Lint, formatting and configured typecheck pass. Full suite: **6,457 pass,
  20 optional skips**. Explicit Metal FFI/effects/desktop/Brush run: **30 pass,
  174 assertions**. No timing budget or timeout was increased.

- Known-good browser reference: `81bf56e5c`. The prescribed comparison reports
  **0 changed of 4 images; manifest geometry/styles EXACT**.
- GPU browser sessions used `--enable-features=CanvasDrawElement`, with
  `windowEffects().hostsEnabled()` verified true. Actual pointer dragging and
  resizing gave identical Brush geometry on both revisions: `(150,110,720,430)`.
  Cube captures were inspected and the settled outgoing window was off-desktop.
- Real common native boot rendered all nine desktop icons, grid, taskbar and
  Calculator/Brush content. Inspected GPU screenshots cover genie, fire, dust,
  wobble, resized Brush, its appearing sheet, and cube. Selected captures are
  durable in the [implementation story](../blog/2026-10-04-windows-in-motion.md).
- OS-queued macOS pointer events delivered through SDL moved Brush by `(50,40)`
  and resized it from `640×400` to `720×450`. Maximize/restore returned to the
  original geometry. Its sheet accepted Cancel and
  returned false. The run exited naturally with **zero tracked native resources**.
- A common-desktop effect journey exceeded 1,700 frame submissions without timing
  queue overflow and exited naturally with zero resources. This is not a quiet
  performance baseline or a physical HID test.
- Physical input, multi-display scale changes, native text editing/IME,
  accessibility and full catalog acceptance retain their separate epic gates.
  Filer still rejects its unrelated native `icon` appearance command; Brush's
  existing session-history warning (`beginSessionById` unsupported) is not
  resolved by window animation. Tray-target windows remain explicitly unsupported
  by the native mount service. No new fake-success path admits these capabilities.
