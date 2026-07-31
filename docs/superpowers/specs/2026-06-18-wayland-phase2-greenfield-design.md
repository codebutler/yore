# Wayland Phase 2 — Greenfield integration → first pixels — design

**Status:** design (Phase 1 complete). Sub-steps 2a→2c.
**Parent:** `2026-06-18-wayland-guest-gui-design.md` (Phase 2). Phase 1 done on `nix-wasm@wayland-phase1`.

## Goal
Replace the Phase 1 JS wl-server *stub* with the real **Greenfield** compositor (vendored into pc),
so a guest Wayland client (wl-eyes) renders as **pixels in a pc yore-window**. First pixels.

## Confirmed mechanism (scout)
- **Greenfield dist is prebuilt** (`~/Code/greenfield/packages/compositor/dist`, CJS, ~6.9MB; +
  `libs/compositor-wasm/dist/{libxkbcommon.js 4.8MB,libpixman.js 740KB}` Emscripten UMD). No CDN imports.
  Vendor: bun-bundle the compositor dist → `vendor/greenfield/greenfield.mjs`; load the two UMD wasm
  libs as classic `<script src>` before `initWasm()`. (~12MB total — acceptable.)
- **Boot API:** `await initWasm(); const s = await createCompositorSession({mode:'floating'});
  s.userShell.actions.initScene(()=>({canvas: hiddenDriver, id:'driver'})); s.globals.register();`
  (advertises wl_compositor/wl_shm/wl_seat/xdg_wm_base). DOM-windows mode = drive off
  `s.userShell.events.surface*` + paint `surfaceContentUpdated.content.bitmap`.
- **Connection seam (no Greenfield source change):** `const client = s.display.createClient(id)`;
  inbound `client.connection.message({buffer: Uint32Array, fds})`; outbound
  `client.connection.onFlush = (wireMessages)=>{…}`. **shm fd is just a `Uint8Array`** (`Shm.ts`
  `createPool`: `poolMemory = fd as Uint8Array`) — so a guest shm pool = the wl-device resolving the
  vfd to a `Uint8Array` VIEW over guest memory and passing it in `fds`. No copy; live view.
- **Surface→yore-window:** `surfaceCreated`→`mountWindow({app:'linux',instanceKey:surfaceId,…})`;
  `surfaceContentUpdated`→`ctx.drawImage(content.bitmap,0,0)` (set canvas w/h); `surfaceTitleUpdated`→
  `win.setTitle`; `surfaceDestroyed`→`closeWindow`. Reverse input: yore-window pointer/keyboard →
  `s.userShell.actions.pointerMotion/notifyKey/…`.
- **Threading inversion (mandatory):** `WlDevice` runs in the kernel **worker** (`wasm_virtio_notify`
  is a synchronous in-worker wasm import); Greenfield runs on the **main thread**. So: worker decodes
  vring → `postMessage({type:'wayland-out',clientId,buffer,fds})` → main thread `client.connection.message`
  → `onFlush` → `postMessage({type:'wayland-in',…})` back → worker injects into the IN vring (model on
  the 9P/console host↔worker pattern in `kernel-host.js`).

## Decomposition
### 2a — vendor + boot Greenfield in pc; smoke with Greenfield's OWN web:// wl-eyes (no guest)
- bun-bundle compositor dist → `vendor/greenfield/greenfield.mjs` (+ provenance/SOURCE.md, build note);
  wasm UMD libs loadable. Grep-guard: no CDN.
- New `js/linux/wayland-compositor.js`: init Greenfield, hidden driver canvas (in the Linux app shadow
  root or body), `globals.register()`, wire `surface*` events → a yore-window + canvas paint.
- Smoke: `createAppLauncher(s,'web').launch('<greenfield>/examples/webapps/wl-eyes/dist/eyes.html')`
  — Greenfield's prebuilt web:// wl-eyes (iframe/MessagePort, ZERO guest) → a yore-window paints the eyes.
  **Validates vendoring + surface→yore-window + first pixels** with no guest risk. Playwright screenshot.

### 2b — worker→main wl-wire inversion + guest-memory shm pools
- Re-sync `vendor/linux-wasm/` from `nix-wasm@wayland-phase1` (brings `runtime/virtio/{wl-device,vring,…}.js`
  + the kernel/initramfs with virtio_wl + waylandproxyd). (Or keep wl-device files pc-local until the
  nix-wasm branch merges — decide at impl.)
- Replace the in-worker echo/stub path: worker posts outbound Wayland bytes to main thread → feed
  `client.connection.message`; `onFlush` replies posted back → worker injects to IN vring. If the wasm
  import must complete synchronously (RISK), use a SAB-futex sync point like the 9P ring instead of bare
  postMessage.
- vfd→`Uint8Array` resolution for `wl_shm_create_pool` (the `fd_to_vfd` path built in 1c): resolve the
  guest shm vfd to a live `Uint8Array` view over guest memory; pass as the fd to Greenfield.

### 2c — surface→yore-window mapping + input + run guest wl-eyes → FIRST PIXELS
- Full `surfaceCreated/Destroyed/TitleUpdated/ContentUpdated/ActivationUpdated` → yore-window lifecycle;
  forward yore-window pointer/keyboard → `userShell.actions`.
- Port `wl-eyes.nix` to `nix-wasm@wayland-phase1`, bake into initramfs/store, re-vendor into pc.
- Boot Linux app → guest auto/launch wl-eyes → eyes render + track pointer in a real pc yore-window.
  Playwright screenshot = the Phase 2 deliverable.

## Riskiest unknowns
1. **Guest-memory shm pools in Greenfield (HIGH):** vfd→live `Uint8Array` view over guest mem must be
   correct + stay valid for the pool lifetime; wrong offset/size = garbage pixels/crash.
2. **Worker→main inversion (MED-HIGH):** if `wasm_virtio_notify` must complete synchronously, bare
   `postMessage` breaks the import contract → need SAB-futex sync (9P-ring style).
3. **Greenfield bundling (MED):** CJS workspace cross-deps; bun-bundle entry config; UMD wasm-lib load
   order before `initWasm()`; any dynamic `import()` needing rewrite. ~12MB page weight.
4. **xdg_wm_base (LOW, verify):** wl-eyes needs it; `globals.register()` should advertise it.

## Where the work lands
- pc worktree `wayland-phase2`: `vendor/greenfield/` (new), `js/linux/wayland-compositor.js` (new),
  `js/apps/linux/` wiring, `index.html` (UMD libs), re-vendored `vendor/linux-wasm/`.
- nix-wasm@wayland-phase1: port `wl-eyes.nix` + bake (for 2c).
- Browser testing via Playwright (Greenfield is browser TS — Node can't show pixels).
