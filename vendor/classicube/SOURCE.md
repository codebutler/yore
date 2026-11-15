# ClassiCube — vendored web client

- Upstream: https://github.com/UnknownShadow200/ClassiCube (modified BSD 3-clause — see LICENSE)
- Revision: `4c996331bf60b4ba8d0f7f6200f5b77f011ea6e8` (master, 2026-07)
- Toolchain: Emscripten 3.1.74
- Vendored: 2026-07-09 by `vendor/classicube/build.sh` (re-run to refresh)

`ClassiCube.js` is a single-threaded, **MODULARIZE'd** Emscripten factory
(`createClassiCube`); `ClassiCube.wasm` is the WebGL-rendered runtime. Loaded by
`js/apps/classicube/engine.js` (factory script loaded once; called per launch)
and run on the **main thread** (its interop is deeply DOM-coupled — 2D-canvas
font rendering, clipboard, on-screen keyboard, fullscreen — so a
Worker/OffscreenCanvas port is not viable; off-thread WebGL also hits
emscripten's EGL-proxies-to-main wall, and software rendering would make a 3D
voxel engine unplayable). MODULARIZE is required for relaunch — a re-injected
classic-script glue throws "Identifier 'ExitStatus' already declared" on the
second launch. Single-threaded means no `SharedArrayBuffer`, so it is
COOP/COEP-safe. Never hand-edit either artifact; bump `CC_VERSION` + re-run
`build.sh` and re-record the hashes below.

| File | sha256 |
| --- | --- |
| ClassiCube.js | `abe08d4461ecc046b2b345d2ec799cfa95b002c18548aa567a36a586ccd03978` |
| ClassiCube.wasm | `368b704447af5fb23d917d9ad3f64ae651bff5d4b8407747b96a961d08fbc693` |
| default.zip | `55eac12a9727d209b42694d07dfdca8d50349779ab77ffc11a31d2cb66b45635` |

## Post-build codemod — `patch-glue.mjs`

Under MODULARIZE the emscripten internals live in the factory closure, so the
shared `js/wasm-canvas.js` global `specialHTMLTargets` registration can't reach
them. The codemod (run by `build.sh` after `emcc`) rewrites `findEventTarget` so
the `#canvas` / bare-id selectors resolve straight to `Module.canvas` — the same
approach as DOOM's off-thread glue patch — letting SDL find the canvas inside
the cb-window's shadow root. `engine.js` still applies the transform-free
`getBoundingClientRect` (via `adaptShadowCanvas`) that the sizing/mouse math
needs.

## Source patch — `interop-texturepack.patch`

The stock web client fetches its default texture pack from
`classicube.net/static/default.zip` on boot. That host is unreachable from the
pc desktop and cross-origin-blocked under COEP anyway. The patch makes
`interop_AsyncDownloadTexturePack` return early when the pack is already present
in ClassiCube's virtual filesystem (CCFS) — `js/apps/classicube/engine.js` seeds
`texpacks/default.zip` from the vendored `default.zip` in `preRun`, so textures
are fully offline. (A `Module.ccTexturePackUrl` override is left in as a
belt-and-suspenders relative fallback.)

## `default.zip`

ClassiCube's own freely-distributed default texture pack (its own recreated
16×16 art, not Mojang assets), downloaded from
https://www.classicube.net/static/default.zip. Contains `terrain.png`, GUI/font
sheets, mob skins, and particle/environment textures. 84 KB.

## Scope: singleplayer only

The pc app boots straight into ClassiCube's launcher, which offers
**Singleplayer** (generate + build in a flatgrass/vanilla world; worlds and
settings persist to IndexedDB via CCFS). Multiplayer is intentionally not wired
up — it would require a live WebSocket proxy + login to classicube.net, a remote
runtime dependency that violates the project's no-remote-dependencies rule.

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs classicube
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
