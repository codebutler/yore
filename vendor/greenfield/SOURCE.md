# vendor/greenfield — Greenfield Wayland HTML5 compositor

In-browser Wayland compositor, vendored for the pc Linux app's Wayland GUI
effort (Phase 2). Boots in a pc window and renders Wayland surfaces as pixels
in cb-windows.

## Provenance

- **Upstream:** Greenfield (https://github.com/udevbe/greenfield), extended fork.
- **Source tree:** `~/Code/greenfield` (outside pc).
- **Commit:** `70fcc77` (codebutler/greenfield `master`). The DOM-windows-shell
  chain on top of `5bf2e35` ("wayland-wasm: in-browser Wayland apps on Greenfield
  (extended fork)"):
  - **#1** `fc4966f` — `pointerButton` / `forwardLocalButton` (DOM-windows click injection).
  - **#2** `5a1227f` — xdg_popup grabs/positioning/rendering for the DOM-windows shell:
    fixes the popup grab serial/scene-coords/client-order, the xdg_positioner
    anchor-center miscalc + the constraint-adjustment OR-vs-AND bug, emits a child
    surface's parent/offset + surfaceDestroyed so popups render as positioned overlays,
    and folds in the wl_shm-cursor `updateCursor` fix. (nix-wasm#98–101.)
  - **#5** — `wl_output.mode` refresh is **milli-hertz** (`60` → `60000`); GTK's
    GdkFrameClock computed a ~16.7s frame, freezing every frame-clock-driven repaint
    (the nix-wasm#90 GtkStack page-switch freeze).
  - **#6** — **CSD-by-default** + interactive move: XdgDecorationManager honors client
    mode and emits `surfaceDecorationModeUpdated`; `FloatingDesktopSurface.move`
    forwards `xdg_toplevel.move` → `surfaceMoveRequested`, so a DOM-windows shell draws
    no titlebar for a CSD client and drags it via its own headerbar (#105).
  - **#7** — **maximize/minimize/resize** for DOM-windows shells: new
    `surfaceMaximizeRequested` / `surfaceMinimizeRequested` events + a
    `configureSurfaceSize(cs, w, h)` action; `setMaximized`/`minimize` hand geometry to
    the shell (the scene canvas is a hidden 1×1 driver) while still sending the maximized
    STATE, and `resize` returns early in DOM-windows mode (the shell owns the affordance).
    Fixes the white "double frame" (pc-side) + dead headerbar max/min buttons (#105).
  - **#8** — **client-initiated resize** for DOM-windows shells: `resize` (an app's own
    edge/corner handles → `xdg_toplevel.resize`) now emits `surfaceResizeRequested(cs, edges)`
    instead of returning, so the shell follows the pointer to resize its window +
    `configureSurfaceSize` the guest. `edges` = xdg resize-edge bitmask (top=1/bottom=2/left=4/right=8).
  - **#9** — `configureSurfaceSize` now flushes on a **microtask** (the configure is emitted via
    `XdgSurface.scheduleConfigure` → `queueCancellableMicrotask`, so the old synchronous flush ran
    before the bytes existed and the guest never repainted — a resize/maximize "stretched" the
    stale buffer). It also takes an optional `resizing` flag (carried into `configureResizing`) so a
    shell-driven resize ends cleanly and the client's resize cursor resets (no "stuck cursor").
  - **#143** — **fixed-size CSD window geometry** (codebutler/nix-wasm#143; greenfield source
    `307f48e` + `d65b084` + `080bd34` on branch `claude/nix-wasm-143-bplcb2`). A non-resizable GTK
    CSD window rendered one headerbar-height too short (bottom button row clipped) because GTK3's
    wayland backend sizes a `0x0`-configured window from a fallback captured before its CSD titlebar
    is folded into the size request. `XdgToplevel.maybeConfigureFixedSize()` (on set_min/max_size)
    configures a `min==max` toplevel to its exact declared size; `enforceMinSize()` (on commit)
    configures a min-only toplevel (galculator) up to its declared minimum — putting GTK on the
    explicit-size path that accounts for the titlebar. `Renderer.updateRenderStatesPixelContent`
    also now sends the surface's **window geometry** (shadow-excluded visible rect) in
    `surfaceContentUpdated`, so a DOM-windows shell can frame the window to that rect (resize grip at
    the real edge) while still painting the full buffer. Verified in the browser (gcalctool 364×298,
    galculator 383×432, gtk3-demo unchanged).
  - **#11** — **advertise a real `wl_output` size instead of the driver canvas**
    (codebutler/greenfield branch `claude/xchat-irc-setup-6t6fe6`). `Output` emitted its
    mode/physical-size from the scene canvas, and the DOM-windows shell drives that with a
    hidden **1×1** driver canvas (kept tiny because it carries a GL context — sizing it to
    the desktop would resurrect the full-scene compositing this shell exists to avoid), so
    the compositor announced a 1×1 display. Wayland clients never noticed (they size from
    `xdg_toplevel` configure, and our maximize path hands geometry to the shell rather than
    reading the output), but **rootless Xwayland derives the X SCREEN from the advertised
    output and X clamps windows to the screen** — so every X client came up as a one-pixel
    window (`xdpyinfo`: `dimensions: 1x1 pixels`), and neither a client-side `-geometry`
    nor sommelier's `--scale` could widen it. Same class as #5's mHz refresh-rate fix: a
    `wl_output` field clients legitimately consume, reporting an implementation detail
    instead of reality. `Output.setLogicalSize(w, h)` sets the advertised size and re-emits
    geometry+mode+done to everyone already bound (clients cache output specs at bind time,
    so a resize would otherwise leave a stale X screen); unset, the canvas stays the source
    of truth, so canvas-rendering shells are unchanged. Reachable via the new
    `setSceneOutputSize(sceneId, w, h)` action — pc calls it from
    `js/linux/wayland-compositor.ts` with the viewport, re-published per frame on resize.
    Also **pins `xkeyboard-config`** in `libs/compositor-wasm/xkbcommon/build.sh` (it
    tracked `master` unpinned, and upstream removed the `xkb-base` meson option in
    `7f4bfd3a`, breaking every clean `build_wasm.sh` with `ERROR: Unknown option:
    "xkb-base"`; 2.45 is the last release that has it — libxml2 beside it was already
    pinned).
- **Local patch (DOM-windows focus, popups, min size):** source is
  codebutler/greenfield `b486fdbe` on `cursor/wayland-focus-popups-minsize-a881`
  (one commit ahead of `70fcc77`, not on `master`): `src/Seat.ts`,
  `src/Pointer.ts`, `src/XdgToplevel.ts`, `src/UserShellApi.ts`.
  `deactivateSurfaces()` drops keyboard focus and the activated state when the
  shell focuses a non-Wayland window (and ends a popup grab). A popup grab's
  pointer focus follows the shell's hit-test (`focusLocal`) instead of scene
  `pickView`, which does not match DOM-windows layout — a menu click was landing
  on the parent and dismissing the popup. `surfaceSizeLimitsUpdated` reports the
  committed `xdg_toplevel` min/max so the shell can stop a resize below it.
  `activateSurface` flushes, including on a microtask, so the activated configure
  actually leaves. The bundle's `Seat.deactivate()` also sets `needFocusInit`,
  matching `notifyKeyboardFocusOut`, so the next key resyncs Caps Lock and Num
  Lock. That assignment is not in `b486fdbe`. Transferred into `greenfield.mjs`
  directly; a clean `tsc → esbuild`
  rebuild was not run (see the #143 note below). A rebuild from `70fcc77` drops
  this whole patch. A rebuild from `b486fdbe` keeps the focus, popup, and
  size-limit changes, and still drops `needFocusInit` plus every other local
  patch below that is not in that commit.
- **Local patch (input):** `src/Pointer.ts` + `src/UserShellApi.ts` add
  `forwardLocalButton` / `pointerButton` — the DOM-windows-mode button-injection
  entry point (the upstream local-input API had motion+leave but no button), with
  `wl_pointer.frame` after the button (required by GTK on wl_pointer v5+) and
  `grabSerial` (for popup/combobox grabs). Lets the compositor forward clicks, not
  just motion.
- **Local patch (log noise):** `src/compositor/Session.ts` — the two
  decoder-selection lines ("Will use H.264 WebCodecs/WASM Decoder.") are
  `logger.debug` instead of `logger.info`. The decoder factory is created
  eagerly at session start but only *used* by remote (proxy/H.264-streaming)
  clients; pc only drives the local `wl_shm` path, so the line was pure noise on
  every Linux-app launch. `debug` is a no-op in the default logger, so this
  silences it while leaving `info`/`warn`/`error` intact for any consumer logger.
- **Local patch (pc Wayland Phase 4f):** `src/UserShellApi.ts` adds a
  `requestSurfaceClose(compositorSurface)` action — sends `xdg_toplevel.close` to
  the client (via the desktop surface's `requestClose`) and flushes, the standard
  Wayland window-close path. DOM-windows mode (pc's cb-windows) calls it from the
  window × button so the guest client exits cleanly; `closeClient` only tears down
  the server side, which never reaches the guest over the message-passing bridge.
- **Local patch (pc Wayland Phase 4b):** `src/Shm.ts` `createPool` now clamps the
  pool mapping to the wire-declared `size` instead of the backing fd's
  `byteLength`. The guest virtio_wl shm fd is page-rounded LARGER than the
  declared pool size (posix_fallocate / ftruncate round up to a page), so the
  unclamped mapping made `data.byteLength` exceed the real pool size and a later
  legitimate `wl_shm_pool.resize` tripped a spurious "Can't grow pool" protocol
  error that disconnected the client (the weston-flowers render blocker). Apply
  this same patch upstream-side before any rebuild.
- **Local patch (cursor render):** `src/render/Renderer.ts` `updateCursor` read
  the cursor image as `bufferContents.pixelContent.bitmap`, but a wl_shm / canvas
  buffer (every GTK app's cursor) exposes the decoded `ImageBitmap` DIRECTLY as
  `pixelContent` — the same value `updateRenderStatesPixelContent` hands the
  `surfaceContentUpdated` userShell event as `bitmap:`; only decoded video frames
  wrap it in a `.bitmap` field. So `pixelContent.bitmap` was `undefined`,
  `updateCursor` bailed before `setBrowserCursor`, and the pointer was left hidden
  (`cursor: none`) over every Wayland window (a GTK app's cursor vanished inside
  its window). Fix: accept both shapes — `cursorImage.bitmap !== undefined ?
  cursorImage.bitmap : cursorImage`. Apply upstream-side before any rebuild.
  (Diagnosed + verified via codebutler/nix-wasm#94's demo, which vendors the same
  greenfield: hovering a GTK window now sets `document.body.style.cursor` to a
  `url(data:image/png…)` of the actual cursor instead of `none`.)
- **Local patch (Xwayland first-buffer):** `XdgSurface.commit` used to
  protocol-error (`xdg_surface has never been configured`) when a client
  attached a buffer before acking the first configure. Native clients
  (wl-eyes) do a null commit, wait for configure, then attach; **Xwayland
  via sommelier -X** attaches in the same virtio-wl burst as that null
  commit, before it has dispatched our configure. The error killed the X
  server (`failed to read Wayland events: Broken pipe`) so every X client
  (xeyes, xchat) died after mapping. The patch (a) sends the first
  configure synchronously + `session.flush()` instead of a microtask, and
  (b) skips the unconfigured-buffer protocol error without pretending the
  surface was acked — an earlier revision set `configured = true` here,
  which desynced serial tracking so the *next* X toplevel (XChat's
  Network List) died on `Wrong configure serial`. Unknown configure acks
  are ignored rather than `postError`. Apply upstream-side on
  codebutler/greenfield before any rebuild.
- **Local patch (unconfigured move/resize):** `xdg_toplevel.move` /
  `resize` / `show_window_menu` used to `postError(notConstructed)` when
  the surface had not been configured yet. Xwayland (and GTK dialogs that
  issue a move from a click on the first frame) hit this and the error
  killed the whole X server (`Fatal IO error 11 on X server :1`). Warn
  and ignore, same posture as the unknown-configure-serial patch.
- **Local patch (buffer before xdg_surface):** `xdg_wm_base.get_xdg_surface`
  used to `postError(invalidSurfaceState)` when the wl_surface already had
  a buffer attached. Native clients create the xdg_surface first; **rootless
  Xwayland attaches the X pixmap first for the next toplevel** (XChat
  Network List → main window). The error disconnects the one Wayland client
  that is the entire X server, so the new window never maps. Nested
  Xwayland does not hit this (one root surface). Warn and continue, same
  as the first-buffer / unknown-serial patches. **Follow-on:** skipping
  that `postError` is not enough — `XdgToplevel.onCommit` only called
  `ensureAdded()` on a null commit (`buffer === undefined`). A next
  toplevel that already has a pixmap never fired `surfaceCreated`, so
  titles updated and no yore-window appeared (XChat Network List →
  Connect). `onCommit` now maps whenever `!added`, and only the
  no-buffer case returns before applying state. Apply upstream-side on
  codebutler/greenfield before any rebuild.
- **Local patch (forget a focused toplevel whose role is destroyed):**
  `Seat` tracks the keyboard-focused desktop surface (`focusedSurface`) by
  the *wl_surface*'s destroy listener. A client may destroy only the
  `xdg_toplevel` + `xdg_surface` and keep the wl_surface; **sommelier -X
  does exactly that when an X window unmaps**. The seat then kept the dead
  toplevel as focused, and the next focus change ran its `loseFocus()` →
  `configureActivated(false)` → a toplevel configure and an
  `xdg_surface.configure` marshalled through the destroyed resources, whose
  ids the client had already reused for the next window's `wl_surface` and
  `xdg_surface`. sommelier's libwayland read the stale xdg_surface configure
  as `wl_surface.enter` with the serial as the output id (`invalid object
  (13), type (wl_compositor), message enter(o)`), aborted, and took Xwayland
  and every X client with it: dismissing XChat's "running IRC as root"
  dialog killed XChat (`Fatal IO error 11 … on X server :1`) and any xeyes
  beside it. `XdgToplevel`'s resource destroy listener now calls
  `seat.forgetDesktopSurface(desktopSurface)`, which drops it from
  `focusedSurface` (and its wl_surface listener) without sending anything.
  Apply upstream-side on codebutler/greenfield before any rebuild.
- **Local patch (CSD-by-default on xdg-decoration bind):**
  `getToplevelDecoration` used to `configure(serverSide)` without
  announcing to the shell. GTK3 headerbar apps bind the protocol to
  request CSD; announcing `client` at bind time lets a DOM-windows shell
  drop its frame before the first commit. `set_mode(server)` still flips
  to SSD (wl-eyes). Silent X11 clients never bind, so they stay SSD.
- **Build note:** rebuild with greenfield's **pinned** TypeScript (5.5.2, in
  `packages/compositor/node_modules/typescript`) — `node
  packages/compositor/node_modules/typescript/bin/tsc` from the compositor dir,
  NOT a global `bunx tsc`. Under 5.5.2 the build is clean. A newer global TS
  (≥5.7) surfaces ~30 spurious `ArrayBuffer` vs `SharedArrayBuffer`/`ArrayBufferLike`
  errors in `src/remote/` + `src/web/` from the stricter `lib.dom.d.ts` typed-array
  change — these are a toolchain artifact, not real source bugs, and do NOT need
  `--noEmitOnError false`. (An earlier note here wrongly called them "pre-existing.")
- **License:** `@gfld/compositor` is AGPL-3.0-or-later; `@gfld/compositor-wasm`
  (libpixman / libxkbcommon Emscripten libs) is MIT.

## What is bundled

`@gfld/compositor`'s prebuilt **ESM** dist (`packages/compositor/dist/index.js`)
plus all of its `@gfld/*` workspace deps (`@gfld/common`,
`@gfld/compositor-protocol`, `@gfld/compositor-wasm`,
`@gfld/compositor-ffmpeg-h264`, `@gfld/xtsb`), tree-bundled into a single ES
module. The two Emscripten WASM libs (libpixman ~740KB, libxkbcommon ~4.8MB)
are **embedded as base64 `data:` URIs inside their own JS modules upstream**,
so they bundle inline — there is no separate `.wasm` to load and no classic
`<script>` tag needed. `initWasm()` instantiates them from the inlined data.

The cursor / window-decoration PNGs (`src/assets/*.png`, used only by the
XWayland frame path) are inlined as `data:` URLs via esbuild's `dataurl` loader,
keeping `greenfield.mjs` a single self-contained file with no sidecar assets.

### Files

- `greenfield.mjs` (~6.2 MB) — the bundle. Exports `initWasm`,
  `createCompositorSession`, `createAppLauncher`, plus the event helpers.
- `H264NALDecoder.worker.js` (~1.7 MB) — the h264 NAL decoder worker, bundled
  as a sibling. Loaded lazily via `new Worker(new URL("./H264NALDecoder.worker.js",
  import.meta.url))` and ONLY when a *remote* (proxy) app streams h264 — the
  web:// and (future) guest-shm paths never touch it. Kept next to
  `greenfield.mjs` so the relative worker URL resolves.
- `samples/wl-eyes/` — Greenfield's OWN prebuilt web:// wl-eyes sample
  (`examples/webapps/wl-eyes/dist/{eyes.html,eyes.js,eyes.wasm,eyes.worker.js}`),
  copied so it is served same-origin (the WebAppLauncher `fetch`es the html and
  re-hosts it via iframe `srcdoc` + injected `<base href>`; same-origin avoids
  CORP/COEP breakage under pc's cross-origin isolation). Used by the 2a smoke.

## Build command

Run from the pc worktree root (requires `~/Code/greenfield` checked out at the
commit above, with its workspace `node_modules` symlinks present):

```sh
GF=~/Code/greenfield
bunx esbuild "$GF/packages/compositor/dist/index.js" \
  --bundle --format=esm --loader:.png=dataurl \
  --outfile=vendor/greenfield/greenfield.mjs
bunx esbuild "$GF/packages/compositor/dist/remote/H264NALDecoder.worker.js" \
  --bundle --format=esm --loader:.png=dataurl \
  --outfile=vendor/greenfield/H264NALDecoder.worker.js
mkdir -p vendor/greenfield/samples/wl-eyes
cp "$GF/examples/webapps/wl-eyes/dist/"{eyes.html,eyes.js,eyes.wasm,eyes.worker.js} \
   vendor/greenfield/samples/wl-eyes/
```

esbuild auto-resolves the `@gfld/*` workspace deps from
`packages/compositor/node_modules/@gfld/*` (symlinks into `packages/*` and
`libs/*`).

## No remote dependencies

Verified CDN-free (pc requirement — no unpkg / esm.sh / jsdelivr / cdnjs /
googleapis, no cross-origin subresource under COEP `require-corp`):

```sh
grep -rE 'unpkg|esm\.(sh|run)|jsdelivr|cdnjs|googleapis' vendor/greenfield/  # → no matches
```

The only `import.meta.url` references in the bundle are the wasm modules'
`_scriptDir` (unused — wasm is inlined) and the lazy h264 worker URL (resolved
to the local sibling file).

## Rebuild, do not hand-edit

Per pc's vendoring rule: regenerate from upstream with the command above; never
hand-patch `greenfield.mjs` or the worker.

**#143 note (2026-07-12):** the current `greenfield.mjs` carries the `#143`
geometry deltas above transferred from the byte-identical `b409396` base bundle
(the change is exactly those three source commits — verified by diffing the whole
bundle: only `enforceMinSize`/`maybeConfigureFixedSize` + the Renderer geometry
payload differ; every local patch below is untouched). A clean `tsc → esbuild`
rebuild was **not** run here because (a) `@gfld/compositor-wasm` needs an
Emscripten build (`libs/compositor-wasm/build_wasm.sh`, no toolchain in the dev
container) and (b) the cursor-render + Shm-pool-clamp local patches are **not yet
upstreamed** to greenfield source, so a from-source rebuild would drop them. Before
the next real re-vendor, upstream those local patches into the greenfield checkout
FIRST (as each "Local patch" note instructs), then run the build command above.
