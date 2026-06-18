// js/linux/wayland-compositor.js — host-side Greenfield Wayland compositor (Phase 2, sub-step 2a).
//
// Boots the vendored Greenfield compositor (vendor/greenfield/greenfield.mjs)
// in "DOM-windows" mode: instead of compositing every Wayland surface onto a
// single output canvas, we drive off `session.userShell.events.surface*` and
// map each surface to its OWN pc cb-window with its OWN <canvas>. Greenfield
// still needs ONE driver canvas at `initScene` time (it owns the scene graph /
// renderer); that canvas is kept hidden — the visible pixels live in the
// per-surface window canvases, painted from `surfaceContentUpdated.content.bitmap`.
//
// Surface → cb-window lifecycle (per the Phase 2 design):
//   surfaceCreated        → mountWindow({ app:'linux', instanceKey:<surfaceId>, … })
//                           with a <canvas> created in the window's shadow root.
//   surfaceContentUpdated → size the canvas to the frame + drawImage(bitmap).
//   surfaceTitleUpdated   → win.setTitle(title).
//   surfaceDestroyed      → closeWindow(win).
//
// 2a smoke: launchWebApp(url) drives `createAppLauncher(session,'web')` — used to
// render Greenfield's OWN prebuilt web:// wl-eyes (no guest Linux), proving the
// vendoring + surface→cb-window pipeline end to end.
//
// This module is intentionally self-contained and does NOT touch the linux-wasm
// kernel — the worker→main wl-wire inversion + guest shm pools land in 2b/2c.

import {
  initWasm,
  createCompositorSession,
  createAppLauncher,
} from "../../vendor/greenfield/greenfield.mjs";
import { mountWindow } from "../app-mount.js";
import { closeWindow } from "../window-actions.js";

// Module-level guard: a Greenfield session owns process-global state (the single
// window `message` listener for web-app frames, the wasm libs). Only one
// compositor session may exist per page; subsequent callers share it. This is
// the same shape as other singleton host services (kernel-service), not app
// closure state — the compositor is a system service, not a windowed app.
/** @type {Promise<WaylandCompositor> | null} */
let sessionPromise = null;

/**
 * @typedef {import('../../vendor/greenfield/greenfield.mjs').CompositorSession} CompositorSession
 * @typedef {import('../../vendor/greenfield/greenfield.mjs').AppContext} AppContext
 */

/**
 * @typedef {object} WaylandCompositor
 * @property {CompositorSession} session
 * @property {(url: string | URL) => AppContext} launchWebApp
 * @property {() => Map<string, HTMLElement>} windows
 */

/**
 * @typedef {object} SurfaceRecord
 * @property {HTMLElement | null} win
 * @property {HTMLCanvasElement | null} canvas
 * @property {CanvasRenderingContext2D | null} ctx
 * @property {{ bitmap: ImageBitmap, width: number, height: number }[] | null} pending
 *   Frames received before the window finished mounting (coalesced to the latest).
 *   Set to null once the window's canvas is live.
 */

/**
 * Boot (or return the already-booted) Greenfield compositor and wire its
 * surface lifecycle to pc cb-windows. Idempotent — concurrent callers await
 * the same in-flight boot (no double-mount race).
 *
 * @returns {Promise<WaylandCompositor>}
 */
export function getWaylandCompositor() {
  return (sessionPromise ||= boot());
}

async function boot() {
  // 1. Load the two Emscripten wasm libs (libpixman / libxkbcommon). They are
  //    inlined as base64 data URIs inside the bundle, so this neither fetches
  //    a .wasm nor needs a classic <script> — it just instantiates them.
  await initWasm();

  // 2. Create the floating-mode session. 'floating' gives the built-in window
  //    manager (xdg_toplevel move/resize semantics) which the wl-eyes client
  //    relies on; the DOM-windows shell layers our cb-windows on top.
  const session = await createCompositorSession({ mode: "floating" });
  session.userShell.events.notify = (variant, message) =>
    console.warn("[greenfield]", variant, message);

  // 3. initScene needs ONE driver canvas (Greenfield's renderer target). In
  //    DOM-windows mode it never becomes visible — the per-surface window
  //    canvases are what the user sees. Keep it off-screen but attached so the
  //    renderer's size probes work. A fixed 1×1 is fine; the real per-window
  //    sizes come from each surface's content frame.
  const driverCanvas = document.createElement("canvas");
  driverCanvas.id = "cb-wayland-driver";
  driverCanvas.width = 1;
  driverCanvas.height = 1;
  Object.assign(driverCanvas.style, {
    position: "fixed",
    left: "-99999px",
    top: "0",
    width: "1px",
    height: "1px",
    pointerEvents: "none",
  });
  document.body.appendChild(driverCanvas);
  session.userShell.actions.initScene(() => ({ canvas: driverCanvas, id: "driver" }));

  // 4. Advertise the Wayland globals (wl_compositor / wl_shm / wl_seat /
  //    xdg_wm_base). wl-eyes binds xdg_wm_base, so this must run before any
  //    client connects.
  session.globals.register();

  // surfaceKey (string "<clientId>:<surfaceId>") → SurfaceRecord
  /** @type {Map<string, SurfaceRecord>} */
  const surfaces = new Map();
  const keyOf = (cs) => `${cs.client.id}:${cs.id}`;

  const events = session.userShell.events;

  events.surfaceCreated = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    if (surfaces.has(key)) return;
    // Reserve the slot synchronously so a fast surfaceContentUpdated that lands
    // before the async mount resolves doesn't trigger a second mount.
    /** @type {SurfaceRecord} */
    const record = { win: null, canvas: null, ctx: null, pending: [] };
    surfaces.set(key, record);

    mountWindow({
      app: "linux",
      instanceKey: key,
      title: "Wayland",
      width: 320,
      height: 240,
      setup(win, root) {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        canvas.style.display = "block";
        canvas.style.imageRendering = "pixelated";
        root.appendChild(canvas);
        const ctx = canvas.getContext("2d");
        record.win = win;
        record.canvas = canvas;
        record.ctx = ctx;
        // Drain any frames that arrived before the window finished mounting.
        const pending = record.pending;
        record.pending = null;
        for (const content of pending) paintSurface(record, content);
      },
    }).catch((e) => {
      console.error("[greenfield] mountWindow failed", e);
      surfaces.delete(key);
    });
  };

  events.surfaceContentUpdated = (compositorSurface, content) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record) return;
    if (!record.ctx) {
      // Window still mounting — queue the latest frame (coalesce to one).
      if (record.pending) record.pending = [content];
      return;
    }
    paintSurface(record, content);
  };

  events.surfaceTitleUpdated = (compositorSurface, title) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (record?.win && typeof record.win.setTitle === "function") {
      record.win.setTitle(title || "Wayland");
    }
  };

  events.surfaceDestroyed = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    const record = surfaces.get(key);
    if (!record) return;
    surfaces.delete(key);
    if (record.win) closeWindow(record.win);
  };

  /** @type {WaylandCompositor} */
  const compositor = {
    session,
    launchWebApp(url) {
      const launcher = createAppLauncher(session, "web");
      const u = url instanceof URL ? url : new URL(url, document.baseURI);
      return launcher.launch(u);
    },
    windows() {
      const out = new Map();
      for (const [key, rec] of surfaces) if (rec.win) out.set(key, rec.win);
      return out;
    },
  };
  return compositor;
}

/**
 * @param {SurfaceRecord} record
 * @param {{ bitmap: ImageBitmap, width: number, height: number }} content
 */
function paintSurface(record, content) {
  const { bitmap, width, height } = content;
  const w = width || bitmap.width;
  const h = height || bitmap.height;
  const { canvas, ctx, win } = record;
  if (!canvas || !ctx) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    // Grow the window body to fit the surface's native pixel size on first
    // real frame (the 320×240 mount default is a placeholder).
    if (win) {
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
  }
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0);
}
