// sdk/platform/vendors/wayland/compositor.ts — host-side Greenfield Wayland compositor (Phase 2, sub-step 2a).
//
// Boots the vendored Greenfield compositor (vendor/greenfield/greenfield.mjs)
// in "DOM-windows" mode: instead of compositing every Wayland surface onto a
// single output canvas, we drive off `session.userShell.events.surface*` and
// map each surface to its OWN pc yore-window with its OWN <canvas>. Greenfield
// still needs ONE driver canvas at `initScene` time (it owns the scene graph /
// renderer); that canvas is kept hidden — the visible pixels live in the
// per-surface window canvases, painted from `surfaceContentUpdated.content.bitmap`.
//
// Surface → yore-window lifecycle (per the Phase 2 design):
//   surfaceCreated        → reserve a slot. mountWindow only once the surface
//                           has a client set_title or a buffer larger than 1×1
//                           (rootless: Xwayland's dummy first-commit is neither).
//                           Never invent the title "Wayland".
//                           SSD (pc titlebar/frame) unless xdg-decoration
//                           negotiated `client` mode OR window-geometry
//                           insets look like a CSD shadow (GTK3 headerbar
//                           apps that never finished the protocol). Silent
//                           X11 clients do not bind that protocol and have
//                           no shadow insets, so they get a yore-pc frame.
//   surfaceContentUpdated → size the canvas to the frame + drawImage(bitmap);
//                           may be the trigger that finally maps the window.
//   surfaceTitleUpdated   → win.setTitle(title); may be the trigger that maps.
//   surfaceDestroyed      → closeWindow(win).
//
// 2a smoke: launchWebApp(url) drives `createAppLauncher(session,'web')` — used to
// render Greenfield's OWN prebuilt web:// wl-eyes (no guest Linux), proving the
// vendoring + surface→yore-window pipeline end to end.
//
// This module is intentionally self-contained and does NOT touch the linux-wasm
// kernel — the worker→main wl-wire inversion + guest shm pools land in 2b/2c.

import {
  initWasm,
  createCompositorSession,
  createAppLauncher,
} from "../../../../vendor/greenfield/greenfield.mjs";
import type {
  CompositorSurface,
  CompositorSession,
  AppContext,
} from "../../../../vendor/greenfield/greenfield.d.mts";
import type { CanvasPixels } from "../../renderer/canvas-values-contract.ts";
import type { WindowHandle } from "../../renderer/dom/window.ts";
import { computeResizeGeometry, type ResizeLimit } from "./resize.ts";
import {
  clientDisplayTitle,
  clientDrawsDecorations,
  hideFromTaskbar,
  shouldMapToplevel,
} from "./map-policy.ts";
import type { WindowGeometry } from "./map-policy.ts";
import { getDevHook } from "../../dev-hooks.ts";
import type { WaylandSurfaceView, WaylandWindowHost } from "./contract.ts";
import { applyWaylandBodySize } from "./window-body-size.ts";

// Module-level guard: a Greenfield session owns process-global state (the single
// window `message` listener for web-app frames, the wasm libs). Only one
// compositor session may exist per page; subsequent callers share it. This is
// the same shape as other singleton host services (kernel-service), not app
// closure state — the compositor is a system service, not a windowed app.
/** @type {Promise<WaylandCompositor> | null} */
let sessionPromise: Promise<WaylandCompositor> | null = null;

// Gated diagnostic logging (set `window.__linuxWlDebug = true` before boot).
const wlDebug = typeof window !== "undefined" && getDevHook("__linuxWlDebug") === true;

// Wire trace: `localStorage["yore.linux.wlTrace"]="1"`, then reload. Keeps the
// last 600 messages each way per guest client in `globalThis.__wlTrace[id]`:
// time, direction, object id, the SERVER's class for that id, opcode, first
// argument word, size. When a client dies of "invalid object (N), type (T),
// message m(o)", find the message whose object the server and the client
// disagree about (the client's message name says what it thinks the id is).
const wlTrace = (() => {
  try {
    return (
      typeof localStorage !== "undefined" && localStorage.getItem("yore.linux.wlTrace") === "1"
    );
  } catch {
    return false;
  }
})();

function traceWire(
  clientId: string,
  dir: "in" | "out",
  bytes: Uint8Array,
  objects: Record<number, object | undefined>,
) {
  const g = globalThis as { __wlTrace?: Record<string, string[]> };
  const ring = ((g.__wlTrace ??= {})[clientId] ??= []);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const now = performance.now().toFixed(0);
  for (let off = 0; off + 8 <= bytes.length; ) {
    const id = view.getUint32(off, true);
    const word = view.getUint32(off + 4, true);
    const size = word >>> 16;
    if (size < 8) break;
    const arg = size >= 12 ? view.getUint32(off + 8, true) : "-";
    const kind = objects[id]?.constructor?.name ?? "?";
    ring.push(`${now} ${dir} ${id}:${kind} op${word & 0xffff} a0=${arg} size=${size}`);
    off += size;
  }
  if (ring.length > 600) ring.splice(0, ring.length - 600);
}

/**
 * @property session
 * @property launchWebApp
 * @property windows
 * @property destroyGuestClient
 *   Tear down the Greenfield client + its pc windows when the guest closes its
 *   ctx (the Wayland client exited). The prompt teardown path (vs the close-button
 *   safety timeout); also handles apps that exit on their own.
 * @property feedFromGuest
 *   Phase 4f: feed a guest connection's outbound wayland bytes into a Greenfield
 *   client (one-way). Any server→client response flows back asynchronously over
 *   the IN queue via `setPushIn`'s sink.
 * @property setPushIn
 *   Phase 4f: install the SINGLE async server→guest IN sink (the boot handle's
 *   `pushIn`). EVERY server→client message Greenfield emits — replies,
 *   xdg_surface.configure, pointer/keyboard, frame callbacks, wl_buffer.release,
 *   and server→client fds (the keymap) — goes through it to the IN vring + IRQ,
 *   waking the guest if it's parked.
 * @property pointerMove
 *   Phase 2 (2c): forward pointer motion to a guest surface (input + repaint nudge).
 */
export type WaylandCompositor = {
  session: CompositorSession;
  launchWebApp: (url: string | URL) => AppContext;
  windows: () => Map<string, WindowHandle>;
  destroyGuestClient: (clientId: number | string) => void;
  feedFromGuest: (clientId: number | string, buffer: Uint8Array, fds?: Uint8Array[]) => void;
  setPushIn: (
    fn: ((clientId: string | number, bytes: Uint8Array, fds?: Uint8Array[]) => void) | null,
  ) => void;
  pointerMove: (x: number, y: number, key?: string) => boolean;
};

/**
 * @property win
 * @property surface
 * @property canvas
 * @property ctx
 * @property pending
 *   Frames received before the window finished mounting (coalesced to the latest).
 *   Set to null once the window's canvas is live.
 * @property [cs] the Greenfield CompositorSurface (for input forwarding).
 * @property [clientId] the Greenfield client id (for closeClient).
 * @property [destroying] set once we've initiated teardown (avoids loops).
 * @property [isPopup] true for an xdg_popup/subsurface overlay (no yore-window).
 * @property [parentKey] the parent surface key, for positioning the overlay.
 * @property [_scale] parent CSS-px-per-buffer-px scale.
 * @property [_csd] true when the client draws its own decorations (no pc titlebar).
 * @property [_geometry] last xdg window geometry (CSD shadow-inset heuristic).
 * @property [_bufW] last buffer width.
 * @property [_bufH] last buffer height.
 * @property [_moving] true while an xdg_toplevel.move drag is in progress.
 * @property [_moveAnchor] pointer-to-window offset captured at move start.
 * @property [_lastCfg] last size+state
 *   sent to the guest via configureSurfaceSize (dedups idempotent repaints; cleared on restore).
 * @property [_resizing] true while an xdg_toplevel.resize drag is in progress.
 * @property [_resizeEdges] xdg resize-edge bitmask for the active resize.
 * @property [_resizeStart]
 *   pointer + window rect captured at resize start.
 * @property [_pendingCfg] latest size+state
 *   queued for the rAF-throttled configure during a resize.
 * @property [_cfgRaf] requestAnimationFrame handle for the throttled configure.
 * @property [_geomInset] true while the full-buffer canvas is offset to show the
 *   client's window geometry inset (CSD shadow-margin crop; see applyWindowGeometry).
 * @property [_stopResizeObservation] watches the frame size to drive a per-frame
 *   guest configure during an interactive resize (smooth realtime resize; wireLifecycle).
 * @property [_framedSize] window identity and last accepted "WxH" body size
 *   handed to setBodySize (reframe dedup).
 * @property [_bodySizeRequest] exact body-size request currently applying; a
 *   synchronous nested paint replaces it so stale work cannot commit.
 */
type SurfaceRecord = {
  win: WindowHandle | null;
  surface: WaylandSurfaceView | null;
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
  pending:
    | {
        bitmap: ImageBitmap;
        width: number;
        height: number;
        geometry?: { x: number; y: number; width: number; height: number };
      }[]
    | null;
  cs?: CompositorSurface;
  clientId?: string | number;
  destroying?: boolean;
  isPopup?: boolean;
  parentKey?: string;
  _scale?: { sx: number; sy: number };
  _csd?: boolean;
  _geometry?: WindowGeometry;
  _bufW?: number;
  _bufH?: number;
  _moving?: boolean;
  _moveAnchor?: { x: number; y: number };
  _lastCfg?: { w: number; h: number; resizing?: boolean } | null;
  _resizing?: boolean;
  _resizeEdges?: number;
  _resizeStart?: { px: number; py: number; left: number; top: number; w: number; h: number };
  _pendingCfg?: { w: number; h: number; resizing?: boolean } | null;
  _cfgRaf?: number;
  _geomInset?: boolean;
  _stopResizeObservation?: () => void;
  _framedSize?: { readonly win: WindowHandle; readonly framed: string };
  _bodySizeRequest?: object;
  /** xdg_toplevel min/max in window-geometry px. 0 on an axis means unbounded. */
  _sizeLimits?: {
    minWidth: number;
    minHeight: number;
    maxWidth: number;
    maxHeight: number;
  };
  _popupInput?: boolean;
  /** True while mountWindow is in flight — prevents a title + buffer pair
   *  from starting two mounts for the same surface. */
  _mapping?: boolean;
};

/**
 * Boot (or return the already-booted) Greenfield compositor and wire its
 * surface lifecycle to pc yore-windows. Idempotent — concurrent callers await
 * the same in-flight boot (no double-mount race).
 *
 * @returns {Promise<WaylandCompositor>}
 */
export function getWaylandCompositor(host: WaylandWindowHost): Promise<WaylandCompositor> {
  return (sessionPromise ||= boot(host));
}

async function boot(host: WaylandWindowHost) {
  // 1. Load the two Emscripten wasm libs (libpixman / libxkbcommon). They are
  //    inlined as base64 data URIs inside the bundle, so this neither fetches
  //    a .wasm nor needs a classic <script> — it just instantiates them.
  await initWasm();

  // 2. Create the floating-mode session. 'floating' gives the built-in window
  //    manager (xdg_toplevel move/resize semantics) which the wl-eyes client
  //    relies on; the DOM-windows shell layers our yore-windows on top.
  const session = await createCompositorSession({ mode: "floating" });
  session.userShell.events.notify = (variant, message) =>
    console.warn("[greenfield]", variant, message);

  // 3. initScene needs ONE driver canvas (Greenfield's renderer target). In
  //    DOM-windows mode it never becomes visible — the per-surface window
  //    canvases are what the user sees. Keep it off-screen but attached so the
  //    renderer's size probes work. A fixed 1×1 is fine; the real per-window
  //    sizes come from each surface's content frame.
  const driverCanvas = document.createElement("canvas");
  driverCanvas.id = "yore-wayland-driver";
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

  // 3b. Tell the compositor what size to ADVERTISE over wl_output. Without
  //     this it advertises the driver canvas above — i.e. a 1×1 display.
  //     Wayland clients never noticed (they size from xdg_toplevel configure,
  //     and our maximize path hands geometry to this shell rather than reading
  //     the output), but ROOTLESS XWAYLAND derives the X screen from the
  //     advertised output and X clamps windows to the screen: every X client
  //     came up as a one-pixel window, with `xdpyinfo` reporting
  //     `dimensions: 1x1 pixels`. Neither a client-side -geometry nor
  //     sommelier's --scale can widen that — the screen itself is the limit.
  //     (Greenfield-side half: codebutler/greenfield's Output.setLogicalSize.)
  //
  //     The viewport is the right "monitor" here: guest windows are yore-windows
  //     positioned across the whole desktop, and an X screen slightly larger
  //     than the visible area is normal and harmless, whereas one that is too
  //     small silently truncates windows. We deliberately do NOT subtract the
  //     taskbar: this shell computes maximize geometry itself, so the output
  //     size does not drive window placement, and measuring the taskbar would
  //     mean reaching into system-owned DOM this module does not own.
  const publishOutputSize = () => {
    const w = Math.max(1, Math.round(window.innerWidth));
    const h = Math.max(1, Math.round(window.innerHeight));
    session.userShell.actions.setSceneOutputSize("driver", w, h);
  };
  publishOutputSize();
  // Clients cache output specs at bind time, so a resize must re-publish or a
  // long-lived X server keeps a stale screen. Coalesce to one call per frame:
  // a drag-resize fires continuously, and each call re-emits to every bound
  // client (Xwayland then re-runs its RandR screen resize).
  let outputSizeFrame = 0;
  window.addEventListener("resize", () => {
    if (outputSizeFrame) return;
    outputSizeFrame = requestAnimationFrame(() => {
      outputSizeFrame = 0;
      publishOutputSize();
    });
  });

  // 4. Advertise the Wayland globals (wl_compositor / wl_shm / wl_seat /
  //    xdg_wm_base). wl-eyes binds xdg_wm_base, so this must run before any
  //    client connects.
  session.globals.register();

  // surfaceKey (string "<clientId>:<surfaceId>") → SurfaceRecord
  /** @type {Map<string, SurfaceRecord>} */
  const surfaces: Map<string, SurfaceRecord> = new Map();
  // key → { title?, appId? }. Greenfield emits surfaceTitleUpdated /
  // surfaceAppIdUpdated as the client's set_title / set_app_id requests arrive,
  // which is BEFORE the toplevel role triggers surfaceCreated — so when the title
  // lands there's no surface record (or window) yet. Stash it here so a titled
  // client mounts with its real caption. Untitled surfaces do not fall back to
  // "Wayland"; they stay unmapped until a real buffer arrives, then map with
  // noTaskButton (see map-policy.ts).
  /** @type {Map<string, { title?: string, appId?: string }>} */
  const titleMeta: Map<string, { title?: string; appId?: string }> = new Map();
  const keyOf = (cs: CompositorSurface) => `${cs.client.id}:${cs.id}`;
  const metaFor = (key: string) => {
    let m = titleMeta.get(key);
    if (!m) titleMeta.set(key, (m = {}));
    return m;
  };
  const clientTitle = (key: string) => clientDisplayTitle(titleMeta.get(key));

  // key → 'client' | 'server'. Negotiated via xdg-decoration BEFORE the surface
  // maps (surfaceDecorationModeUpdated). 'client' = the guest draws its own
  // decorations (CSD, e.g. a GTK3 headerbar) → mount with NO pc titlebar to
  // avoid a double frame (#105). Absent or 'server' = the shell (pc chrome)
  // decorates UNLESS window-geometry insets say the client is already drawing
  // CSD (GTK3 calculator through sommelier that never finished the protocol).
  // Silent X11 clients (Xwayland / GTK2 / xeyes) never bind the protocol and
  // have no shadow insets, so they get SSD.
  /** @type {Map<string, 'client'|'server'>} */
  const decoMode: Map<string, "client" | "server"> = new Map();

  function csdFor(key: string, record?: SurfaceRecord) {
    return clientDrawsDecorations(
      decoMode.get(key),
      record?._geometry,
      record?._bufW,
      record?._bufH,
    );
  }
  // Latest pointer position in viewport coords. A CSD window has no pc titlebar to
  // drag, so xdg_toplevel.move (→ surfaceMoveRequested) drives the drag from here.
  const lastPointer = { x: 0, y: 0 };
  document.addEventListener(
    "pointermove",
    (ev) => {
      lastPointer.x = ev.clientX;
      lastPointer.y = ev.clientY;
    },
    { capture: true, passive: true },
  );

  const events = session.userShell.events;

  // Map a reserved toplevel onto a yore-window. Callers decide WHEN (title
  // already known, or a real-sized buffer arrived); this just does the mount
  // once. Untitled surfaces get noTaskButton so they never mint a "Wayland"
  // (or blank) taskbar chip — sommelier -X is rootless, and the compositor
  // itself is not a window.
  function mapToplevel(key: string) {
    const record = surfaces.get(key);
    if (!record || record.win || record._mapping || record.destroying || record.isPopup) return;
    const title = clientTitle(key);
    record._mapping = true;
    // SSD unless xdg-decoration said `client` or window-geometry insets
    // already look like a CSD shadow. See clientDrawsDecorations.
    const csd = csdFor(key, record);
    record._csd = csd;

    host
      .mountToplevel({
        instanceKey: key,
        title,
        clientDecorated: csd,
        hideFromTaskbar: hideFromTaskbar(title),
      })
      .then(({ window: win, surface }) => {
        record._mapping = false;
        if (!surfaces.has(key) || record.destroying) {
          host.close(win);
          surface.dispose();
          return;
        }
        record.win = win;
        record.surface = surface;
        if (record._sizeLimits) win.setContentSizeLimits(record._sizeLimits);
        wireInput(record);
        wireLifecycle(record);
        watchFocus(record);
        // Drain any frames that arrived before the window finished mounting.
        const pending = record.pending;
        record.pending = null;
        if (pending) for (const content of pending) paintSurface(record, content, host);
      })
      .catch((e) => {
        record._mapping = false;
        console.error("[greenfield] mountWindow failed", e);
      });
  }

  events.surfaceCreated = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    if (surfaces.has(key)) return;
    // Reserve the slot synchronously so a fast surfaceContentUpdated that lands
    // before the async mount resolves doesn't trigger a second mount — and so
    // an untitled 1×1 dummy can sit here unmapped without becoming a window.
    /** @type {SurfaceRecord} */
    const record: SurfaceRecord = {
      win: null,
      surface: null,
      canvas: null,
      ctx: null,
      pending: [],
      cs: compositorSurface,
      clientId: compositorSurface.client?.id,
      destroying: false,
    };
    surfaces.set(key, record);
    if (shouldMapToplevel({ title: clientTitle(key) })) mapToplevel(key);
  };

  // --- 3a: input forwarding (yore-window body canvas → Greenfield seat) --------
  //
  // The browser already hit-tested which window a pointer event belongs to
  // (it landed on THIS surface's canvas), so we use the DOM-windows direct-
  // delivery actions (pointerMotion/pointerLeave) with surface-LOCAL coords.
  // Coords map: the canvas backing store is the surface's native pixel size,
  // but its CSS box may be scaled (window resize) — divide the pointer offset
  // within the rendered rect by the rect size and multiply by the native size.
  function surfaceCoords(record: SurfaceRecord, ev: { clientX: number; clientY: number }) {
    const { surface } = record;
    if (!surface) return null;
    const rect = surface.clientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const backing = surface.backingSize();
    const backingWidth = record._bufW ?? backing.width;
    const backingHeight = record._bufH ?? backing.height;
    const sx = ((ev.clientX - rect.left) / rect.width) * backingWidth;
    const sy = ((ev.clientY - rect.top) / rect.height) * backingHeight;
    return { x: sx, y: sy };
  }

  function wireInput(record: SurfaceRecord) {
    const { surface, cs } = record;
    if (!surface || !cs) return;
    const actions = session.userShell.actions;
    const toButtonCode = (b: number) => (b === 0 || b === 1 || b === 2 ? b : null);
    surface.onPointer((ev) => {
      if (ev.phase === "enter") {
        // Pointer enter is not focus. Keyboard focus follows the pc window's
        // active flag (watchFocus); activating here stole it back on hover.
        return;
      }
      if (ev.phase === "move") {
        // Interactive move in progress (CSD window dragged via xdg_toplevel.move):
        // reposition the yore-window from the pointer and don't forward motion — the
        // compositor grab owns the pointer for the duration of the move.
        if (record._moving && record.win && record._moveAnchor) {
          record.win.setFrame({
            left: ev.clientX - record._moveAnchor.x,
            top: ev.clientY - record._moveAnchor.y,
          });
          return;
        }
        // Interactive resize in progress (CSD window's own edge/corner handle via
        // xdg_toplevel.resize): drive the yore-window geometry from the pointer and tell
        // the guest to repaint at the new size. Don't forward motion during the resize.
        if (record._resizing && record.win && record._resizeStart) {
          const s = record._resizeStart;
          const g = computeResizeGeometry(
            s,
            record._resizeEdges ?? 0,
            ev.clientX - s.px,
            ev.clientY - s.py,
            resizeFloor(record._sizeLimits),
            resizeCeil(record._sizeLimits),
          );
          const win = record.win;
          win.setFrame({ width: g.w, height: g.h, left: g.left, top: g.top });
          scheduleConfigureGuestSize(record, g.w, g.h, true);
          return;
        }
        const p = surfaceCoords(record, ev);
        if (!p) return;
        try {
          actions.pointerMotion(cs, p.x, p.y);
        } catch (e) {
          console.debug("[wayland] pointerMotion failed", String(e));
        }
        return;
      }

      if (ev.phase === "down") {
        surface.focus();
        const code = toButtonCode(ev.button);
        if (code === null) return;
        surface.capturePointer(ev.pointerId);
        try {
          actions.pointerButton(cs, code, false);
        } catch (e) {
          console.debug("[wayland] pointerButton failed", String(e));
        }
        return;
      }
      if (ev.phase !== "up") {
        if (ev.phase === "leave") {
          try {
            actions.pointerLeave?.(cs);
          } catch (e) {
            console.debug("[wayland] pointerLeave failed", String(e));
          }
        }
        return;
      }
      const code = toButtonCode(ev.button);
      record._moving = false; // end any interactive move on release
      if (record._resizing) {
        // End the interactive resize and send a final, un-throttled configure at the
        // settled size so the guest lands exactly on the released window size.
        record._resizing = false;
        if (record._cfgRaf) {
          cancelAnimationFrame(record._cfgRaf);
          record._cfgRaf = 0;
        }
        // Final configure with resizing=false: ends the guest's resize interaction (so its
        // resize cursor resets) and lands it exactly on the released window size.
        if (record.win) {
          const size = record.win.offsetSize();
          configureGuestSize(record, size.width, size.height, false);
        }
      }
      if (code === null) return;
      surface.releasePointer(ev.pointerId);
      try {
        actions.pointerButton(cs, code, true);
      } catch (e) {
        console.debug("[wayland] pointerButton failed", String(e));
      }
    });
    surface.onKey((ev) => {
      try {
        actions.notifyKey(
          new KeyboardEvent(ev.kind === "down" ? "keydown" : "keyup", {
            key: ev.key,
            code: ev.code,
            location: ev.location,
            repeat: ev.repeat,
            shiftKey: ev.modifiers.shift,
            altKey: ev.modifiers.alt,
            ctrlKey: ev.modifiers.ctrl,
            metaKey: ev.modifiers.meta,
          }),
          ev.kind === "down",
        );
      } catch (e) {
        console.debug("[wayland] notifyKey failed", String(e));
      }
    });
  }

  // --- 3b: window lifecycle (yore-window × ⇄ guest xdg_toplevel) ----------------
  //
  // Clicking the yore-window × must ask the GUEST client to exit (closeClient →
  // the client's socket closes → its xdg_toplevel/surface tear down), not just
  // yank the pc window out from under a still-running process. We override the
  // window's close action so × routes to closeClient; the resulting
  // surfaceDestroyed then does the real closeWindow + map cleanup. If the
  // client is already gone, fall through to a direct closeWindow.
  // Tell a guest surface to repaint at its yore-window's current BODY size (CSS px,
  // 1:1 with the shm buffer) so a shell-driven geometry change relayouts the guest
  // crisply instead of pc CSS-scaling a stale buffer. Deduped against the last size
  // sent so an idempotent repaint (paintSurface → setBodySize → same size) doesn't
  // ping-pong.
  // Send an explicit size to the guest (deduped against the last size sent so an
  // idempotent repaint — paintSurface → setBodySize → same size — doesn't ping-pong).
  // `resizing` carries the interactive-resize state: true while dragging an edge, false
  // on the final configure. It's part of the dedup key so the resize-end configure
  // (resizing flips true→false, often at an unchanged size) is always sent — without it
  // the guest stays in its resize state and the resize cursor sticks.
  function configureGuestSize(record: SurfaceRecord, w: number, h: number, resizing: boolean) {
    if (!record?.cs) return;
    w = Math.round(w);
    h = Math.round(h);
    if (w < 1 || h < 1) return;
    const last = record._lastCfg;
    if (last && last.w === w && last.h === h && last.resizing === resizing) return;
    record._lastCfg = { w, h, resizing };
    try {
      session.userShell.actions.configureSurfaceSize(record.cs, w, h, resizing);
    } catch (e) {
      console.debug("[wayland] configureSurfaceSize failed", String(e));
    }
  }

  // rAF-throttled size config: an interactive resize fires pointermove far faster than
  // the guest can repaint, so coalesce to one configure per frame (the latest size).
  function scheduleConfigureGuestSize(
    record: SurfaceRecord,
    w: number,
    h: number,
    resizing: boolean,
  ) {
    record._pendingCfg = { w, h, resizing };
    if (record._cfgRaf) return;
    record._cfgRaf = requestAnimationFrame(() => {
      record._cfgRaf = 0;
      const p = record._pendingCfg;
      record._pendingCfg = null;
      if (p) configureGuestSize(record, p.w, p.h, p.resizing ?? false);
    });
  }

  // Final configure at the settled body size with resizing=false — ends any
  // interactive-resize state (so a compositor-driven resize the guest was tracking
  // is cleared). The canvas fills the body at this point (the inset is re-applied on
  // the next idle paint), so its rect is the true content size.
  function configureGuestToBody(record: SurfaceRecord) {
    if (!record?.surface) return;
    const rect = record.surface.clientRect();
    configureGuestSize(record, rect.width, rect.height, false);
  }

  // Keyboard focus follows the pc window, including when focus moves to a window
  // this compositor does not own. Hover must not grab it back (see wireInput).
  function watchFocus(record: SurfaceRecord) {
    const win = record.win;
    const cs = record.cs;
    if (!win || !cs) return;
    let wasActive = host.frameState(win).active;
    if (wasActive) {
      try {
        session.userShell.actions.activateSurface(cs);
      } catch (e) {
        console.debug("[wayland] activateSurface failed", String(e));
      }
    }
    win.onFlagsChange(() => {
      const active = host.frameState(win).active;
      if (active === wasActive) return;
      wasActive = active;
      if (active) {
        try {
          session.userShell.actions.activateSurface(cs);
        } catch (e) {
          console.debug("[wayland] activateSurface failed", String(e));
        }
        return;
      }
      // Switching between two Wayland windows clears the old one before the new
      // one is marked active. Wait a turn, then release only if none remain.
      queueMicrotask(() => {
        if (record.destroying) return;
        for (const other of surfaces.values()) {
          if (other.win && !other.destroying && host.frameState(other.win).active) return;
        }
        try {
          session.userShell.actions.deactivateSurfaces();
        } catch (e) {
          console.debug("[wayland] deactivateSurfaces failed", String(e));
        }
      });
    });
  }

  function wireLifecycle(record: SurfaceRecord) {
    const { win } = record;
    if (!win) return;
    // pc-driven resize: when the yore-window resize handle settles at a new size,
    // tell the guest to repaint at the new body size (crisp relayout, not a scaled
    // stale buffer). Skipped while maximized (the maximize handler owns that size).
    // The settle (windowHandle's onGeomSettled — the former yore-window-geom-changed
    // event, #874 W2) also fires after a move, but the dedup in
    // configureGuestToBody no-ops when the size is unchanged.
    win.onGeomSettled(() => {
      if (host.frameState(win).maximized) return;
      configureGuestToBody(record);
    });
    // Smooth realtime resize. yore-window resizes its body continuously during a grip
    // drag but only announces onGeomSettled on SETTLE, so a settle-only configure
    // makes the guest repaint just once at the end — during the drag pc CSS-stretches a
    // stale buffer. Observe the body's live size instead and, WHILE a resize is in
    // progress (grip or the client's own edge-grab), drive a per-frame (rAF-throttled)
    // configure at the live size so the guest re-renders its buffer each frame. The
    // first tick undoes any geometry inset so the canvas fills the growing body rather
    // than staying pinned at a fixed buffer rect. Idle body-size changes (a normal
    // repaint's setBodySize) are ignored — the guard is resizeInProgress — so there's
    // no feedback loop (setBodySize is also suppressed mid-resize via shellOwnsSize).
    if (typeof ResizeObserver !== "undefined") {
      const stopObserving = win.observeSize(() => {
        if (!resizeInProgress(record, host)) return;
        if (record._geomInset) resetCanvasFill(record);
        const r = record.surface?.clientRect();
        if (r && r.width >= 1 && r.height >= 1) {
          scheduleConfigureGuestSize(record, r.width, r.height, true);
        }
      });
      record._stopResizeObservation = stopObserving;
    }
    // Destroy the pc window directly, bypassing our own close-action override
    // (which routes through closeClient) so we never re-enter it. closeWindow →
    // the close-action override → … would loop forever otherwise.
    const destroyNow = () => {
      host.setCloseAction(win, null);
      host.close(win);
    };
    // The × button calls closeWindow, which invokes this override. Send the
    // GUEST client a graceful Wayland close (xdg_toplevel.close) so it runs its
    // own shutdown and EXITS; its surfaceDestroyed then does the real teardown.
    //
    // Why not closeClient: (1) over the guest bridge that only tears down the
    // Greenfield side — there is no real socket, so the guest process keeps
    // running (wl-eyes used to leak this way). requestSurfaceClose emits the
    // protocol close, which DOES flow to the guest (onFlush → pushIn).
    // (2) Xwayland is one Wayland client for every X window. closeClient on
    // that id drops DISPLAY=:1 for the whole guest; sommelier hangup-exits
    // and inittab takes ~5s to respawn — "× on xeyes, then nothing else can
    // open :1 until you open a new tab."
    host.setCloseAction(win, () => {
      if (record.destroying) {
        destroyNow();
        return;
      }
      record.destroying = true;
      try {
        session.userShell.actions.requestSurfaceClose(record.cs as CompositorSurface);
      } catch (e) {
        console.debug("[wayland] requestSurfaceClose failed; closing window directly", String(e));
        destroyNow();
        return;
      }
      // Safety net: if the client ignores xdg_toplevel.close (wedged, or a
      // silent X11 client with no WM_DELETE_WINDOW), drop THIS pc window
      // after a grace period. Do not closeClient — see (2) above.
      setTimeout(() => {
        if (!surfaces.has(keyOf(record.cs as CompositorSurface))) return;
        destroyNow();
      }, 2000);
    });
  }

  // --- popup overlays (xdg_popup / subsurface) -------------------------------
  // Combobox dropdowns, menus, and tooltips are child surfaces positioned
  // relative to their parent. They are not desktop surfaces (no titlebar, not a
  // yore-window), so they get a bare fixed-position <canvas> overlay anchored to the
  // parent window's body canvas + the popup's parent-relative offset.
  /**
   * @param {string} key
   * @param {{ id: number, client: string, dx: number, dy: number }} parent
   * @returns {SurfaceRecord}
   */
  function mountPopupOverlay(
    key: string,
    parent: { id: number; client: string; dx: number; dy: number },
  ): SurfaceRecord {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    Object.assign(canvas.style, {
      position: "fixed",
      // Above every yore-window (those top out below the always-on-top band) and
      // below dialogs. Each popup stacks above the one before it.
      zIndex: String(9000 + surfaces.size),
      // No box-shadow: a GTK popup (menu / combo dropdown) draws its OWN shadow inside
      // its buffer's transparent margins, so a shell shadow here is a double shadow —
      // and it's what lingered after the popup closed (the "leftover shadow"). Same
      // class of bug as the CSD window white-box: don't add chrome the guest already draws.
      imageRendering: "pixelated",
    });
    // `yore-popup` is the desktop hit-test contract: a press here is not a press
    // on the empty desktop, so it must not deactivate the parent window.
    canvas.classList.add("yore-popup");
    document.body.appendChild(canvas);
    /** @type {SurfaceRecord} */
    const record: SurfaceRecord = {
      win: null,
      surface: null,
      canvas,
      ctx: canvas.getContext("2d"),
      pending: null,
      cs: undefined,
      isPopup: true,
      parentKey: `${parent.client}:${parent.id}`,
    };
    surfaces.set(key, record);
    return record;
  }

  // The popup canvas is what the browser hit-tests. Scene pickView cannot see it:
  // the shell positions every window itself, so a click that falls through to the
  // parent is delivered there and the popup grab reads it as an outside click,
  // which dismisses the menu. Deliver the event to the popup surface instead.
  function wirePopupInput(record: SurfaceRecord) {
    const canvas = record.canvas;
    const cs = record.cs;
    if (!canvas || !cs || record._popupInput) return;
    record._popupInput = true;
    const actions = session.userShell.actions;
    const local = (ev: { clientX: number; clientY: number }) => {
      const rect = canvas.getBoundingClientRect();
      const bw = record._bufW || canvas.width || 1;
      const bh = record._bufH || canvas.height || 1;
      return {
        x: ((ev.clientX - rect.left) / (rect.width || 1)) * bw,
        y: ((ev.clientY - rect.top) / (rect.height || 1)) * bh,
      };
    };
    const motion = (ev: { clientX: number; clientY: number }) => {
      const p = local(ev);
      try {
        actions.pointerMotion(cs, p.x, p.y);
      } catch (e) {
        console.debug("[wayland] popup pointerMotion failed", String(e));
      }
    };
    canvas.addEventListener("pointermove", motion);
    canvas.addEventListener("pointerdown", (ev) => {
      motion(ev);
      if (ev.button > 2) return;
      canvas.setPointerCapture(ev.pointerId);
      try {
        actions.pointerButton(cs, ev.button, false);
      } catch (e) {
        console.debug("[wayland] popup pointerButton failed", String(e));
      }
      ev.preventDefault();
    });
    canvas.addEventListener("pointerup", (ev) => {
      motion(ev);
      if (ev.button > 2) return;
      try {
        actions.pointerButton(cs, ev.button, true);
      } catch (e) {
        console.debug("[wayland] popup pointerButton failed", String(e));
      }
      if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    });
  }

  /**
   * @param {SurfaceRecord} record
   * @param {{ dx: number, dy: number } | undefined} parent
   */
  function positionPopupOverlay(
    record: SurfaceRecord,
    parent: { dx: number; dy: number } | undefined,
  ) {
    const parentRec = record.parentKey ? surfaces.get(record.parentKey) : undefined;
    const anchor = parentRec?.surface;
    if (!anchor || !record.canvas) return;
    const r = anchor.clientRect();
    const backing = anchor.backingSize();
    const bw = parentRec?._bufW ?? backing.width;
    const bh = parentRec?._bufH ?? backing.height;
    const sx = r.width / (bw || 1); // CSS px per buffer px
    const sy = r.height / (bh || 1);
    record.canvas.style.left = r.left + (parent?.dx ?? 0) * sx + "px";
    record.canvas.style.top = r.top + (parent?.dy ?? 0) * sy + "px";
    record._scale = { sx, sy };
  }

  events.surfaceContentUpdated = (compositorSurface, content) => {
    const key = keyOf(compositorSurface);
    let record = surfaces.get(key);
    // A child surface (xdg_popup / subsurface — combobox dropdowns, menus,
    // tooltips) carries `content.parent`. It is NOT a desktop surface, so
    // surfaceCreated never fired; render it as a positioned overlay anchored to
    // its parent window's body canvas instead of a yore-window.
    if (!record && content.parent) {
      record = mountPopupOverlay(key, content.parent);
    }
    if (!record) return;
    // Rootless: an untitled toplevel stays unmapped until it paints something
    // larger than Xwayland's 1×1 first-commit dummy. Queue the frame first so
    // setup() drains it once the window exists.
    if (!record.win && !record.isPopup) {
      const bw = content.width || content.bitmap?.width || 0;
      const bh = content.height || content.bitmap?.height || 0;
      if (shouldMapToplevel({ title: clientTitle(key), bufferWidth: bw, bufferHeight: bh })) {
        mapToplevel(key);
      }
    }
    if (!record.ctx && !record.surface) {
      // Window still mounting — queue the latest frame (coalesce to one).
      if (record.pending) record.pending = [content];
      return;
    }
    if (record.isPopup) {
      if (!record.cs) {
        record.cs = compositorSurface;
        wirePopupInput(record);
      }
      positionPopupOverlay(record, content.parent);
      paintSurface(record, content, host);
      const s = record._scale || { sx: 1, sy: 1 };
      if (record.canvas instanceof HTMLCanvasElement) {
        record.canvas.style.width = record.canvas.width * s.sx + "px";
        record.canvas.style.height = record.canvas.height * s.sy + "px";
      }
      return;
    }
    paintSurface(record, content, host);
  };

  events.surfaceTitleUpdated = (compositorSurface, title) => {
    const key = keyOf(compositorSurface);
    metaFor(key).title = title;
    const record = surfaces.get(key);
    const caption = clientTitle(key);
    if (record && !record.win && shouldMapToplevel({ title: caption })) {
      mapToplevel(key);
      return;
    }
    if (record?.win) {
      // A previously-untitled dialog that later gets a WM_NAME should appear
      // in the taskbar under that name, not stay hidden as a nameless chip.
      if (caption) host.setTaskButtonHidden(record.win, false);
      record.win.setTitle(caption);
    }
  };

  // app-id is identity (grouping), not a caption. Stash it but do not use it
  // as a window title — that was the path that put "Wayland"/"Xwayland" in
  // the taskbar for a rootless compositor that is not itself a window.
  events.surfaceAppIdUpdated = (compositorSurface, appId) => {
    metaFor(keyOf(compositorSurface)).appId = appId;
  };

  // 3b: reflect Greenfield's activation state onto pc. When Greenfield makes a
  // guest surface active (it became the focused/raised toplevel), raise the
  // matching yore-window so pc's active chrome + key-handler stack agree with the
  // seat focus. Avoid re-entrancy: activateWindow only flips pc state.
  events.surfaceActivationUpdated = (compositorSurface, active) => {
    if (!active) return;
    const record = surfaces.get(keyOf(compositorSurface));
    if (record?.win && !host.frameState(record.win).active) {
      try {
        record.win.activate();
      } catch (e) {
        console.debug("[wayland] activateWindow failed", String(e));
      }
    }
  };

  // xdg-decoration negotiation (#105). Usually arrives BEFORE the first commit,
  // so mapToplevel reads decoMode at mount time. If it lands late (a CSD client
  // that bound the protocol after mapping), flip the live window onto the CSD
  // path: `.wl-csd` hides pc's titlebar/frame so we don't double-decorate.
  events.surfaceDecorationModeUpdated = (compositorSurface, mode) => {
    const key = keyOf(compositorSurface);
    decoMode.set(key, mode);
    const record = surfaces.get(key);
    if (!record?.win) return;
    applyDecorationChrome(record, csdFor(key, record));
  };

  // A CSD client asked to interactively move its own toplevel (the user grabbed its
  // headerbar → xdg_toplevel.move). The yore-window position is owned by pc, so start
  // following the pointer here, anchored to the window's current offset under the
  // cursor; wireInput's pointermove repositions until pointerup.
  events.surfaceMoveRequested = (compositorSurface) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record?.win) return;
    record._moving = true;
    const frame = record.win.frame();
    record._moveAnchor = {
      x: lastPointer.x - frame.left,
      y: lastPointer.y - frame.top,
    };
    try {
      record.win.activate();
    } catch {
      /* raise is best-effort */
    }
  };

  // A CSD client asked to (un)maximize its own toplevel (the headerbar maximize
  // glyph, or a double-click on the headerbar). The yore-window geometry is owned by
  // pc, so drive the pc maximize/restore and tell the guest the new size to repaint
  // at. The compositor has already sent the maximized STATE so GTK adapts its chrome.
  events.surfaceMaximizeRequested = (compositorSurface, maximized) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record?.win) return;
    const win = record.win;
    if (maximized) {
      if (!host.frameState(win).maximized) host.maximize(win);
      // Repaint the guest to fill the working area. CSD windows are borderless
      // (no titlebar / frame / body padding), so the body content box equals the
      // working area exactly — no measurement/animation-timing dependency.
      const wa = host.workingArea();
      record._lastCfg = { w: wa.width, h: wa.height };
      try {
        session.userShell.actions.configureSurfaceSize(
          record.cs as CompositorSurface,
          wa.width,
          wa.height,
        );
      } catch (e) {
        console.debug("[wayland] configureSurfaceSize (maximize) failed", String(e));
      }
    } else {
      if (host.frameState(win).maximized) host.unmaximize(win);
      // 0×0 = "client picks its own size": GTK restores its remembered size and
      // commits; paintSurface then frames the yore-window to it.
      record._lastCfg = null;
      try {
        session.userShell.actions.configureSurfaceSize(record.cs as CompositorSurface, 0, 0);
      } catch (e) {
        console.debug("[wayland] configureSurfaceSize (restore) failed", String(e));
      }
    }
  };

  // A CSD client asked to minimize its own toplevel (the headerbar minimize glyph).
  // Hide the yore-window to the taskbar; the guest keeps running and restores on click.
  events.surfaceMinimizeRequested = (compositorSurface) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record?.win) return;
    try {
      host.minimize(record.win);
    } catch (e) {
      console.debug("[wayland] minimizeWindow failed", String(e));
    }
  };

  // A CSD client started an interactive resize from its OWN edge/corner handle
  // (xdg_toplevel.resize). pc owns the yore-window geometry, so capture the start rect +
  // edges and let wireInput's pointermove follow the pointer (computeResizeGeometry) and
  // repaint the guest via configureSurfaceSize; pointerup ends it. A maximized window
  // ignores the resize (restore first). The pointer is already captured on the canvas
  // from the pointerdown that started the grab, so the moves arrive here.
  events.surfaceSizeLimitsUpdated = (compositorSurface, limits) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record) return;
    record._sizeLimits = limits;
    record.win?.setContentSizeLimits(limits);
  };

  events.surfaceResizeRequested = (compositorSurface, edges) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record?.win || host.frameState(record.win).maximized) return;
    const win = record.win;
    const frame = win.frame();
    record._resizing = true;
    record._resizeEdges = edges;
    record._resizeStart = {
      px: lastPointer.x,
      py: lastPointer.y,
      // CSD windows are borderless (no titlebar/frame/padding), so the window outer box
      // equals the guest buffer size — resize it directly.
      left: frame.left,
      top: frame.top,
      w: frame.width,
      h: frame.height,
    };
    try {
      win.activate();
    } catch {
      /* raise is best-effort */
    }
  };

  // The guest surface went away (client exited, toplevel destroyed, or our own
  // closeClient took effect). Tear down the pc window + drop the map entry.
  // `destroying` is already set if this came from the × button's closeClient.
  events.surfaceDestroyed = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    const record = surfaces.get(key);
    if (!record) return;
    surfaces.delete(key);
    titleMeta.delete(key);
    decoMode.delete(key);
    record.destroying = true;
    record._stopResizeObservation?.();
    if (record.isPopup) {
      // A popup's "win" is its overlay canvas, not a yore-window — just remove it.
      if (record.canvas instanceof HTMLCanvasElement) record.canvas.remove();
      return;
    }
    if (record.win) {
      // Clear our close-action override first so closeWindow does its plain
      // destroy (the guest is already gone; don't re-route through closeClient).
      host.setCloseAction(record.win, null);
      host.close(record.win);
    }
  };

  // --- the guest wl-wire bridge (Phase 4f) -----------------------------------
  //
  // The linux-wasm guest's virtio_wl device (in the kernel worker) posts a
  // client's outbound wayland bytes to the main thread via os.wayland (boot
  // option). We feed those into a Greenfield client created off the LOW-LEVEL
  // seam `session.display.createClient(id)`; the client's `connection.onFlush`
  // gives us the compositor's server→client bytes (and fds), which we deliver
  // back to the guest asynchronously over the IN vring via `pushIn`. One
  // Greenfield client per guest ctx vfd_id (the `clientId`).

  /** clientId (string) → { client } */
  const guestClients = new Map();

  // Phase 4f: the SINGLE async server→guest IN sink (the boot handle's `pushIn`),
  // installed by kernel-service via setPushIn once the kernel is up. EVERY
  // server→client message Greenfield emits — replies, xdg_surface.configure,
  // pointer/keyboard, frame callbacks, wl_buffer.release, and server→client fds
  // (the keymap) — is delivered over the IN vring (which raises the IRQ and wakes
  // the guest if it's parked in poll()/wl_display_dispatch). No synchronous SEND
  // window any more — that dropped events firing after its bounded drain.
  /** @type {((clientId: string|number, bytes: Uint8Array, fds?: Uint8Array[]) => void) | null} */
  let pushIn: ((clientId: string | number, bytes: Uint8Array, fds?: Uint8Array[]) => void) | null =
    null;

  /** Get (or lazily create) the Greenfield client for a guest connection. */
  function guestClientFor(clientId: string | number) {
    const key = String(clientId);
    let entry = guestClients.get(key);
    if (entry) return entry;
    const client = session.display.createClient(key);
    // Greenfield's server→client fd-passing facility. Several protocol events
    // ship an fd to the client (most notably wl_keyboard.keymap, which carries
    // the xkb keymap as a memory-backed fd). Greenfield asks the client's
    // `userData.inputOutput.mkstempMmap(blob)` to allocate that fd; the web://
    // path uses WebInputOutput (returns a Uint8Array as the "fd"). For a guest
    // client the fd must become a host→guest virtio_wl vfd the client receives
    // over SCM_RIGHTS, so we instead return a tagged carrier whose BYTES we lift
    // out in onFlush below and pass to pushIn (→ host VFD_NEW + VFD_RECV). The
    // carrier's `.fd` is the object that lands in the wire message's `fds` array.
    client.userData = { inputOutput: makeGuestInputOutput() };
    entry = { client };
    guestClients.set(key, entry);
    // Outbound: Greenfield → guest. onFlush hands us the queued wire messages;
    // each carries an ArrayBuffer `buffer` written up to `bufferOffset` bytes,
    // plus a `fds` array (the fd VALUES marshalled positionally — for a guest
    // client these are our mkstempMmap carriers). Concatenate the bytes to one
    // blob; collect each carrier's payload bytes IN ORDER. The worker turns each
    // payload into a host→guest vfd and delivers it alongside the reply bytes so
    // the client receives the keymap fd over SCM_RIGHTS.
    client.connection.onFlush = (wireMessages) => {
      let total = 0;
      for (const m of wireMessages) total += m.bufferOffset ?? m.buffer.byteLength;
      const out = new Uint8Array(total);
      let off = 0;
      /** @type {Uint8Array[]} */
      const fdPayloads: Uint8Array[] = [];
      for (const m of wireMessages) {
        const len = m.bufferOffset ?? m.buffer.byteLength;
        out.set(new Uint8Array(m.buffer, 0, len), off);
        off += len;
        for (const fd of m.fds || []) {
          const payload = guestFdPayload(fd);
          if (payload) fdPayloads.push(payload as Uint8Array);
          else console.warn("[wayland] server→client fd is not a guest carrier; dropping", fd);
        }
      }
      if (!out.length && !fdPayloads.length) return;
      if (wlTrace) traceWire(key, "out", out, client.connection.wlObjects);
      // Phase 4f: ONE delivery path. EVERY server→client message — replies,
      // xdg_surface.configure, pointer/keyboard, frame callbacks, wl_buffer.release,
      // and server→client fds (the keymap, in `fdPayloads`) — goes over the IN
      // vring + IRQ via `pushIn`, which wakes the guest if it's parked. There is no
      // synchronous SEND window: Wayland events are async, so treating any of them
      // as a synchronous reply (the old replyTo path) dropped events that fired
      // after the window — notably steady-state frame callbacks (the animation
      // stall). `pushIn` is installed once the kernel is up; before then there is
      // no guest to deliver to, so dropping is correct (warned).
      if (pushIn) {
        if (wlDebug)
          console.debug(
            `[wayland] pushIn client=${key} ${out.length}B${fdPayloads.length ? ` +${fdPayloads.length}fd` : ""} (server→guest)`,
          );
        pushIn(key, out, fdPayloads.length ? fdPayloads : undefined);
      } else {
        console.warn(
          `[wayland] server→client (${out.length}B, ${fdPayloads.length} fd) but no pushIn sink yet; dropping`,
        );
      }
    };
    client.onClose?.().then?.(() => guestClients.delete(key));
    return entry;
  }

  /**
   * Feed a guest connection's outbound wayland bytes into Greenfield. Any
   * server→client response flows back asynchronously over the IN queue via
   * `pushIn` (Phase 4f) — this is a one-way feed.
   * @param {number|string} clientId  the guest ctx vfd_id
   * @param {Uint8Array} buffer       raw wayland wire bytes (4-byte aligned)
   * @param {Uint8Array[]} fds        shm fds as live Uint8Array views over guest mem
   */
  function feedFromGuest(clientId: number | string, buffer: Uint8Array, fds: Uint8Array[] = []) {
    const { client } = guestClientFor(clientId);
    // Greenfield reads the wire as a Uint32Array (wayland messages are u32-
    // aligned). Copy to a fresh, 4-aligned ArrayBuffer to be safe.
    const aligned = buffer.byteLength % 4 === 0 ? buffer : padTo4(buffer);
    const u32 = new Uint32Array(
      aligned.buffer.slice(aligned.byteOffset, aligned.byteOffset + aligned.byteLength),
    );
    // connection.message() is ASYNC (Greenfield parses the wire in a promise), so
    // a malformed message — e.g. a short fd array → "Not enough file descriptors in
    // message object" — rejects ASYNCHRONOUSLY. The old sync try/catch only caught
    // synchronous throws, so that rejection escaped as an UNHANDLED rejection and
    // tripped the desktop's crash screen on an otherwise-recoverable guest message
    // (a heavier GTK app like gtk3-widget-factory could take the whole desktop down
    // mid-render). A single bad guest wayland message must not crash pc, so catch the
    // promise too (mirrors Greenfield's own `connection.message(...).catch(...)`).
    if (wlTrace)
      traceWire(String(clientId), "in", new Uint8Array(u32.buffer), client.connection.wlObjects);
    let result;
    try {
      result = client.connection.message({ buffer: u32, fds: fds || [] });
    } catch (e) {
      console.error(`[wayland] feedFromGuest message() threw for client=${clientId}`, e);
      return;
    }
    result?.catch?.((e: unknown) =>
      console.error(`[wayland] feedFromGuest message() rejected for client=${clientId}`, e),
    );
  }

  // The guest closed a ctx vfd (its Wayland client exited — window ×, or the app
  // quit on its own). Tear down the server-side Greenfield client and close any pc
  // windows backed by its surfaces. This is the prompt teardown path: without it
  // the client lingered until the close-action safety timeout, and Greenfield
  // kept emitting events (pointer, etc.) to the dead ctx (the "recv for unknown
  // vfd_id" flood). clientId is the guest ctx vfd_id, which is also the Greenfield
  // client id (guestClientFor keys the createClient id off it).
  function destroyGuestClient(clientId: number | string) {
    const key = String(clientId);
    guestClients.delete(key);
    // Stop Greenfield emitting to this gone client.
    try {
      session.userShell.actions.closeClient({ id: key });
    } catch (e) {
      console.debug("[wayland] destroyGuestClient closeClient failed", String(e));
    }
    // Close any pc windows for this client's surfaces (mirror surfaceDestroyed).
    // Deleting the current entry during Map for-of iteration is safe per spec.
    for (const [k, rec] of surfaces) {
      if (String(rec.clientId) !== key) continue;
      surfaces.delete(k);
      titleMeta.delete(k);
      rec.destroying = true;
      rec._stopResizeObservation?.();
      if (rec.win) {
        host.setCloseAction(rec.win, null); // plain destroy; the guest is already gone
        host.close(rec.win);
      }
    }
  }

  /** @type {WaylandCompositor} */
  const compositor: WaylandCompositor = {
    session,
    destroyGuestClient,
    launchWebApp(url: string | URL) {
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
    setPushIn(
      fn: ((clientId: string | number, bytes: Uint8Array, fds?: Uint8Array[]) => void) | null,
    ) {
      pushIn = fn;
      if (wlDebug) console.debug(`[wayland] setPushIn installed=${!!fn}`);
    },
    /** Forward pointer motion to a guest surface (input + nudges a repaint).
     *  Targets the first mapped surface if no key given. */
    pointerMove(x: number, y: number, key?: string) {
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

// --- server→client fd passing (the keymap-fd carrier) ----------------------
//
// Greenfield calls `client.userData.inputOutput.mkstempMmap(blob)` to allocate a
// memory-backed fd it then sends to the client (e.g. wl_keyboard.keymap). The
// returned object's `.fd` is what gets marshalled into the wire message's `fds`
// array. For a guest client we can't hand back a real fd here — the fd must
// become a host→guest virtio_wl vfd delivered over SCM_RIGHTS. So mkstempMmap
// returns a CARRIER tagging the blob's bytes; onFlush lifts those bytes out
// (guestFdPayload) and the worker materializes the vfd. The carrier still
// satisfies Greenfield's InputOutputFD shape (write/read/close) so any code that
// touches it post-send doesn't crash, but the bytes are captured at creation.

const GUEST_FD_TAG = Symbol("yore-guest-fd");

/** Build the per-client InputOutput facility Greenfield needs for fd passing. */
function makeGuestInputOutput() {
  return {
    async mkstempMmap(data: { arrayBuffer: () => Promise<ArrayBuffer> }) {
      const bytes = new Uint8Array(await data.arrayBuffer());
      return makeCarrier(bytes);
    },
    // mkfifo/wrapFD aren't exercised by the toytoolkit keymap path; provide
    // minimal stubs so a future fd-passing event doesn't hit an undefined.
    async mkfifo() {
      throw new Error("[wayland] mkfifo unsupported for guest clients");
    },
    // fd is one of Greenfield's own marshalled-fd shapes (WireMessage.fds:
    // Uint8Array | number | object) — opaque to us except the Uint8Array case.
    wrapFD(fd: unknown) {
      if (fd instanceof Uint8Array) return makeCarrier(fd);
      throw new Error("[wayland] wrapFD unsupported for guest clients");
    },
  };
}

type FdCarrier = {
  [GUEST_FD_TAG]: BlobPart | Uint8Array;
  write(): Promise<void>;
  read(): Promise<Blob>;
  readBlob(): Promise<Blob>;
  readStream(): Promise<ReadableStream<Uint8Array>>;
  close(): Promise<void>;
  fd?: FdCarrier;
};

/** A carrier that doubles as both the InputOutputFD and its own `.fd` value, so
 *  whichever Greenfield marshals (it pushes `shmFD.fd`) we can still recognize. */
function makeCarrier(bytes: BlobPart | Uint8Array): FdCarrier {
  const carrier: FdCarrier = {
    [GUEST_FD_TAG]: bytes,
    async write() {},
    async read() {
      return new Blob([bytes as BlobPart]);
    },
    async readBlob() {
      return new Blob([bytes as BlobPart]);
    },
    async readStream() {
      return new Blob([bytes as BlobPart]).stream();
    },
    async close() {},
  };
  // `.fd` is the value marshalled into the wire `fds` array. Point it back at the
  // carrier so guestFdPayload can lift the bytes whether Greenfield kept the
  // carrier or its `.fd`.
  carrier.fd = carrier;
  return carrier;
}

/** Extract the keymap bytes from a marshalled server→client fd, or null. */
function guestFdPayload(fd: unknown) {
  if (fd && typeof fd === "object" && GUEST_FD_TAG in fd) {
    return (fd as Record<symbol, unknown>)[GUEST_FD_TAG];
  }
  if (fd && typeof fd === "object" && "fd" in fd) {
    const inner = (fd as { fd: unknown }).fd;
    if (inner && typeof inner === "object" && GUEST_FD_TAG in inner) {
      return (inner as Record<symbol, unknown>)[GUEST_FD_TAG];
    }
  }
  return null;
}

/** Pad a Uint8Array up to a 4-byte boundary (wayland messages are u32-aligned;
 *  a well-formed guest stream already is, this is belt-and-braces). */
function padTo4(buf: Uint8Array) {
  const padded = new Uint8Array((buf.byteLength + 3) & ~3);
  padded.set(buf);
  return padded;
}

/**
 * Stamp or strip pc chrome on a live yore-window. Late CSD (geometry insets
 * after an SSD mount) relies on `.wl-csd` CSS to hide the titlebar and resize
 * grip that were created at mount.
 */
function applyDecorationChrome(record: SurfaceRecord, csd: boolean) {
  record._csd = csd;
  const win = record.win;
  if (!win) return;
  win.setClientDecorated(csd);
  record.surface?.setDragBlocked(csd);
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem("yore.linux.wlDebug") === "1") {
      console.debug("[linux-wl] chrome", { csd, title: win.label() });
    }
  } catch {
    /* private mode */
  }
}

/**
 * @param {SurfaceRecord} record
 * @param {{ bitmap: ImageBitmap, width: number, height: number, geometry?: { x: number, y: number, width: number, height: number } }} content
 */
function paintSurface(
  record: SurfaceRecord,
  content: {
    bitmap: ImageBitmap;
    width: number;
    height: number;
    geometry?: { x: number; y: number; width: number; height: number };
  },
  host: WaylandWindowHost,
) {
  const { bitmap, width, height } = content;
  const w = width || bitmap.width;
  const h = height || bitmap.height;
  const { canvas, ctx, surface } = record;
  if (!surface && !canvas) return;
  if (surface) {
    surface.setBacking(w, h);
    surface.blitPixels(bitmapPixels(bitmap, w, h));
  } else {
    if (!canvas || !ctx) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0);
  }
  record._bufW = w;
  record._bufH = h;
  if (content.geometry) record._geometry = content.geometry;
  // GTK CSD often paints a shadow-inset geometry after the first map, and
  // sommelier may never have forwarded xdg-decoration. Flip onto the CSD
  // path so we don't keep a yore-pc frame around a window that already
  // drew its own titlebar. (Protocol `client` mode is applied at map /
  // surfaceDecorationModeUpdated; this is the geometry fallback.)
  if (!record._csd && clientDrawsDecorations(undefined, record._geometry, w, h)) {
    applyDecorationChrome(record, true);
  }
  // Frame the yore-window and (for a CSD client) inset it to the window geometry —
  // owns all the body-sizing so the two paths never fight.
  applyWindowGeometry(record, content.geometry, w, h, host);
}

function resizeFloor(limits: SurfaceRecord["_sizeLimits"]): number | ResizeLimit {
  if (!limits) return 60;
  return {
    w: limits.minWidth > 0 ? limits.minWidth : 60,
    h: limits.minHeight > 0 ? limits.minHeight : 60,
  };
}

function resizeCeil(limits: SurfaceRecord["_sizeLimits"]): ResizeLimit | undefined {
  if (!limits || (limits.maxWidth <= 0 && limits.maxHeight <= 0)) return undefined;
  return { w: limits.maxWidth, h: limits.maxHeight };
}

function bitmapPixels(bitmap: ImageBitmap, width: number, height: number): CanvasPixels {
  const staging = new OffscreenCanvas(width, height);
  const context = staging.getContext("2d");
  if (!context) throw new Error("Wayland surface: 2d context unavailable");
  context.drawImage(bitmap, 0, 0);
  const data = context.getImageData(0, 0, width, height);
  return { width, height, data: new Uint8ClampedArray(data.data) };
}

// True while THIS surface's yore-window is being interactively resized — either the
// client-edge path (xdg_toplevel.resize → record._resizing) or pc's own grip on a
// server-decorated window (yore-window stamps the global resizing-window for the drag).
// While it holds, the pointer owns the window size: the shell must not reframe the
// window from an incoming buffer, and the guest is driven to repaint at the live size.
function resizeInProgress(record: SurfaceRecord, host: WaylandWindowHost) {
  return !!record._resizing || (!!record.win && host.isResizing(record.win));
}

// Restore the surface canvas to FILL its yore-window body (undo any geometry inset).
// During an interactive resize the guest repaints at the new body size each frame,
// so the canvas must track the growing/shrinking body instead of staying pinned at a
// fixed buffer rect (the "grip moves away, contents don't resize" case). The idle
// paint after the resize settles re-applies the geometry inset via applyWindowGeometry.
function resetCanvasFill(record: SurfaceRecord) {
  const { win, canvas } = record;
  if (!record.surface && !canvas) return;
  win?.setBodyOverflow("");
  if (canvas) {
    canvas.style.position = "";
    canvas.style.flex = "";
    canvas.style.left = "";
    canvas.style.top = "";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
  }
  record._geomInset = false;
}

// Frame the yore-window to a surface, honouring the client's window geometry.
//
// A compositor decorates a toplevel at its window-geometry size, not the raw
// buffer size. A CSD client (GTK headerbar app) draws its own frame, rounded
// corners, and drop shadow INSIDE its buffer, which therefore carries transparent
// shadow margins around the actual window; `geometry` (xdg_surface.set_window_
// geometry, forwarded by greenfield in surfaceContentUpdated) is the shadow-
// excluded visible rect within that buffer.
//
// We match what a real compositor (mutter/kwin) does with such a window: treat
// the GEOMETRY as the logical window — size the yore-window to it, so the resize
// grip and drag bounds hug the window's real edge — while STILL painting the
// whole buffer, so the client's own drop-shadow fans out beyond that edge instead
// of the grip sitting a shadow-margin (~26px) out in empty space (#143 follow-up).
// The full-buffer canvas is positioned absolutely and offset by -(x,y) so the
// geometry rect lands on the body box; the WindowBody clip is relaxed so the shadow
// overflow shows. Pointer mapping is unaffected — surfaceCoords reads the canvas's
// own bounding rect, which still spans the whole buffer.
//
// No geometry (client set none, or a non-CSD app) → body == buffer, exactly the
// prior behaviour. Requires the greenfield bundle that sends `geometry`; until pc
// re-vendors it, `content.geometry` is undefined and this is a pure no-op.
//
// @param {SurfaceRecord} record
// @param {{ x: number, y: number, width: number, height: number } | undefined} geometry
// @param {number} bw  full buffer width
// @param {number} bh  full buffer height
function applyWindowGeometry(
  record: SurfaceRecord,
  geometry: { x: number; y: number; width: number; height: number } | undefined,
  bw: string | number,
  bh: string | number,
  host: WaylandWindowHost,
) {
  const { win, canvas, surface } = record;
  if (!win || (!surface && !canvas) || record.isPopup) return;
  // DISABLED (#143 regression fix). Cropping the yore-window to the shadow-excluded
  // geometry rect looked right in theory (grip hugs the visible edge) but in
  // practice dropped the client's OWN border + drop-shadow: a GTK CSD app paints
  // those into the buffer margin OUTSIDE the geometry rect, and pc already drops
  // its own titlebar + resize grip for CSD windows (noTitlebar/noResize), so the
  // inset left the window with no frame, no shadow, no border at all ("WTF!!!").
  // A real compositor composites the WHOLE buffer (shadow and all); the geometry
  // rect is only the logical resize/snap region, which pc doesn't need now that
  // #143 is fixed in the compositor (enforceMinSize/maybeConfigureFixedSize) and
  // the grip is a client concern. So: always show the full buffer 1:1.
  const inset = false;
  // The shell owns the size during maximize (fills the work area) or an interactive
  // resize (the pointer drives it, and the guest is being told to repaint at that
  // size each frame — see the ResizeObserver in wireLifecycle). Leave the buffer
  // shown as-is and don't reframe — it converges to the inset on the next idle paint.
  const shellOwnsSize = host.frameState(win).maximized || resizeInProgress(record, host);
  if (shellOwnsSize) return;

  if (inset && geometry) {
    win.setBodyOverflow("visible");
    if (canvas) {
      canvas.style.position = "absolute";
      canvas.style.flex = "none";
      canvas.style.left = -geometry.x + "px";
      canvas.style.top = -geometry.y + "px";
      canvas.style.width = bw + "px";
      canvas.style.height = bh + "px";
    }
    record._geomInset = true;
  } else if (record._geomInset) {
    // Geometry grew back to the full buffer (or was cleared) — undo the inset and
    // restore the canvas to fill the body (100%/100%, the setup default).
    resetCanvasFill(record);
  }

  const bodyW = inset && geometry ? geometry.width : bw;
  const bodyH = inset && geometry ? geometry.height : bh;
  // Reframe once per accepted target-size change (not per frame) so it never
  // fights a later user resize.
  applyWaylandBodySize(record, Number(bodyW), Number(bodyH), {
    setBodySize: host.setBodySize,
    isMaximized: (window) => host.frameState(window).maximized,
    isResizing: (window) => !!record._resizing || host.isResizing(window),
  });
}
