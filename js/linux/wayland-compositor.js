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
 * @property {(clientId: number|string, buffer: Uint8Array, fds: Uint8Array[], replyTo: (reply: Uint8Array) => void) => void} feedFromGuest
 *   Phase 2 (2b): feed a guest connection's outbound wayland bytes into a
 *   Greenfield client; replies flow back via `replyTo` (→ guest IN vring).
 * @property {(x: number, y: number, key?: string) => boolean} pointerMove
 *   Phase 2 (2c): forward pointer motion to a guest surface (input + repaint nudge).
 */

/**
 * @typedef {object} SurfaceRecord
 * @property {HTMLElement | null} win
 * @property {HTMLCanvasElement | null} canvas
 * @property {CanvasRenderingContext2D | null} ctx
 * @property {{ bitmap: ImageBitmap, width: number, height: number }[] | null} pending
 *   Frames received before the window finished mounting (coalesced to the latest).
 *   Set to null once the window's canvas is live.
 * @property {any} [cs] the Greenfield CompositorSurface (for input forwarding).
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
    const record = { win: null, canvas: null, ctx: null, pending: [], cs: compositorSurface };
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

  // --- Phase 2 (2b): the guest wl-wire bridge --------------------------------
  //
  // The linux-wasm guest's virtio_wl device (in the kernel worker) posts a
  // client's outbound wayland bytes to the main thread via os.wayland (boot
  // option). We feed those into a Greenfield client created off the LOW-LEVEL
  // seam `session.display.createClient(id)`; the client's `connection.onFlush`
  // gives us the compositor's reply bytes, which we hand back to the guest via
  // the `replyTo` callback (→ os.wayland_in → IN vring). One Greenfield client
  // per guest ctx vfd_id (the `clientId`).

  /** clientId (string) → { client, replyTo } */
  const guestClients = new Map();

  /** Get (or lazily create) the Greenfield client for a guest connection. */
  function guestClientFor(clientId, replyTo) {
    const key = String(clientId);
    let entry = guestClients.get(key);
    if (entry) {
      entry.replyTo = replyTo; // refresh the reply sink (worker may re-post)
      return entry;
    }
    const client = session.display.createClient(key);
    entry = { client, replyTo };
    guestClients.set(key, entry);
    // Outbound: Greenfield → guest. onFlush hands us the queued wire messages;
    // each carries an ArrayBuffer `buffer` written up to `bufferOffset` bytes
    // (+ fds we don't send back to the guest yet — server→client fd passing is
    // post-2c). Concatenate to one byte blob and ship it to the IN vring.
    client.connection.onFlush = (wireMessages) => {
      let total = 0;
      for (const m of wireMessages) total += m.bufferOffset ?? m.buffer.byteLength;
      const out = new Uint8Array(total);
      let off = 0;
      for (const m of wireMessages) {
        const len = m.bufferOffset ?? m.buffer.byteLength;
        out.set(new Uint8Array(m.buffer, 0, len), off);
        off += len;
      }
      if (out.length && entry.replyTo) entry.replyTo(out);
    };
    client.onClose?.().then?.(() => guestClients.delete(key));
    return entry;
  }

  /**
   * Feed a guest connection's outbound wayland bytes into Greenfield.
   * @param {number|string} clientId  the guest ctx vfd_id
   * @param {Uint8Array} buffer       raw wayland wire bytes (4-byte aligned)
   * @param {Uint8Array[]} fds        shm fds as live Uint8Array views over guest mem
   * @param {(reply: Uint8Array) => void} replyTo  sink for server→client bytes
   */
  function feedFromGuest(clientId, buffer, fds, replyTo) {
    const { client } = guestClientFor(clientId, replyTo);
    // Greenfield reads the wire as a Uint32Array (wayland messages are u32-
    // aligned). Copy to a fresh, 4-aligned ArrayBuffer to be safe.
    const aligned = buffer.byteLength % 4 === 0 ? buffer : padTo4(buffer);
    const u32 = new Uint32Array(
      aligned.buffer.slice(aligned.byteOffset, aligned.byteOffset + aligned.byteLength),
    );
    try {
      client.connection.message({ buffer: u32, fds: fds || [] });
    } catch (e) {
      console.error(`[wayland] feedFromGuest message() failed for client=${clientId}`, e);
    }
  }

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
    feedFromGuest,
    /** Forward pointer motion to a guest surface (input + nudges a repaint).
     *  Targets the first mapped surface if no key given. */
    pointerMove(x, y, key) {
      for (const [k, rec] of surfaces) {
        if (key && k !== key) continue;
        if (rec.cs) {
          try {
            // Activate first so the surface is focused (the Wayland security
            // model only delivers pointer events to the focused surface), then
            // move — wl-eyes repaints + commits, giving Greenfield a fresh frame.
            session.userShell.actions.activateSurface?.(rec.cs);
            session.userShell.actions.pointerMotion(rec.cs, x, y);
          } catch (e) {
            console.debug("[wayland] pointerMotion failed", String(e));
          }
          return true;
        }
      }
      return false;
    },
  };
  return compositor;
}

/** Pad a Uint8Array up to a 4-byte boundary (wayland messages are u32-aligned;
 *  a well-formed guest stream already is, this is belt-and-braces). */
function padTo4(buf) {
  const padded = new Uint8Array((buf.byteLength + 3) & ~3);
  padded.set(buf);
  return padded;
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
