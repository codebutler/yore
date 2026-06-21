# WASM-4 Web Runtime

**Source:** https://github.com/aduros/wasm4 (MIT license)
**Version:** 2.7.1
**Files:**
- `wasm4.js` — slim prebuilt runtime bundle (wasm4 npm package `assets/runtime/slim/wasm4.js`)
- `wasm4.css` — slim prebuilt runtime CSS (same package)

**Patches applied:**
- The `<wasm4-app>` element and its overlay components sized their internal
  containers with `100vmin` (viewport-relative), which is wrong when the
  runtime lives inside a square cb-window body rather than filling the
  viewport. Changed all `100vmin` to `100%` so sizing tracks the host
  container instead. Four edits (all in `wasm4.js`; `wasm4.css` has no
  `vmin`):
  - `.content{width:100vmin;height:100vmin` → `.content{width:100%;height:100%`
  - `wasm4-menu-overlay` `:host{width:100vmin;height:100vmin` → `:host{width:100%;height:100%`
  - `wasm4-notifications` `:host{width:100vmin;height:100vmin` → `:host{width:100%;height:100%`
  - vertical-centering `calc((100% - 220px - 100vmin)/ 2)` → `calc((100% - 220px - 100%)/ 2)`
- No change needed to the `<wasm4-app>` host rule itself — it already
  declares `:host{width:100%;height:100%;display:flex;...}`.

**Rebuild:** Download fresh from https://cdn.jsdelivr.net/npm/wasm4@2.7.1/assets/runtime/slim/
