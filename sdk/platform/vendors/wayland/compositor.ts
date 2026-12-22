// sdk/platform/vendors/wayland/compositor.ts — the shell half of the Wayland
// compositor: guest surfaces as desktop windows.
//
// Greenfield (vendor/greenfield/greenfield.mjs) runs in its own worker
// (greenfield-worker.ts → greenfield-session.ts) behind a message protocol of
// plain values (greenfield-protocol.ts), so the compositor runs on every host
// and renderer: nothing here needs a page. This half maps each toplevel to a
// desktop window (WaylandWindow) and each popup to a WaylandPopupView, paints
// them through worker-owned canvases (native RGBA fallback), and turns window input and
// geometry into compositor commands.
//
// Surface → window lifecycle:
//   surface-created → reserve a slot. Mount only once the surface has a client
//                     set_title or a buffer larger than 1×1 (rootless:
//                     Xwayland's dummy first commit is neither). Never invent
//                     the title "Wayland". SSD (the desktop's titlebar and
//                     frame) unless xdg-decoration negotiated `client` mode or
//                     window-geometry insets look like a CSD shadow (GTK3
//                     headerbar apps that never finished the protocol).
//                     Silent X11 clients bind neither and get a frame.
//   surface-content → size the surface and paint it; may be what maps it.
//   surface-title   → retitle; may be what maps it.
//   surface-destroyed → close the window.

import { postCanvasToWorker } from "../../canvas-worker-bridge.ts";
import { computeResizeGeometry, type ResizeLimit } from "./resize.ts";
import {
  clientDisplayTitle,
  clientDrawsDecorations,
  hideFromTaskbar,
  shouldMapToplevel,
} from "./map-policy.ts";
import type { WindowGeometry } from "./map-policy.ts";
import { getDevHook } from "../../dev-hooks.ts";
import type {
  WaylandCursor,
  WaylandPopupView,
  WaylandRect,
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "./contract.ts";
import { applyWaylandBodySize, shellResizedBody } from "./window-body-size.ts";
import {
  clipboardDataTransferables,
  sanitizeClipboardData,
  type WaylandClipboardData,
} from "./clipboard.ts";
import {
  surfaceKey,
  type GreenfieldCommand,
  type GreenfieldEvent,
  type WaylandGuestFd,
  type WaylandInputFd,
  type WaylandSurfaceContent,
  type WaylandSurfaceRef,
} from "./greenfield-protocol.ts";

export type { WaylandGuestFd } from "./greenfield-protocol.ts";
import { onViewportResize, viewport } from "../../viewport.ts";
import { readLocalStorage } from "../../storage.ts";

// One compositor per desktop: its windows and the guest's clients belong to
// one Greenfield session, so later callers share it. This is the shape of
// other singleton host services (kernel-service), not app closure state —
// the compositor is a system service, not a windowed app.
let sessionPromise: Promise<WaylandCompositor> | null = null;

// Gated diagnostic logging (set `window.__linuxWlDebug = true` before boot).
const wlDebug = typeof window !== "undefined" && getDevHook("__linuxWlDebug") === true;

/** How long a shell-driven body size must hold before the guest is told it. */
const SHELL_RESIZE_SETTLE_MS = 120;

// Trace: `localStorage["yore.linux.wlDebug"]="1"` logs every guest configure,
// settle and body-size request as `[linux-wl] size …` (the chain a window-size
// feedback loop runs through), and every command the compositor worker gets
// and every push to the guest as `[linux-wl] worker …`.
function sizeTracing(): boolean {
  return readLocalStorage("yore.linux.wlDebug") === "1";
}
function sizeTrace(...args: unknown[]): void {
  if (sizeTracing()) console.debug("[linux-wl] size", ...args);
}

// Wire trace: `localStorage["yore.linux.wlTrace"]="1"`, then reload. The
// worker keeps the last 600 messages each way per guest client in its own
// `__wlTrace[id]` (read it with the worker's DevTools context selected).
const wlTrace = readLocalStorage("yore.linux.wlTrace") === "1";

/**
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
 * @property setGuestPipes
 *   Install where a paste into the guest goes: the boot handle's pipeWrite and
 *   pipeClose, for a guest pipe the guest passed (wl_data_offer.receive).
 * @property hostPipeData / hostPipeClose
 *   What the guest wrote into a host pipe it was handed (wl_data_source.send),
 *   and its end: a copy out of the guest.
 * @property pointerMove
 *   Phase 2 (2c): forward pointer motion to a guest surface (input + repaint nudge).
 */
export type WaylandCompositor = {
  windows: () => Map<string, WaylandWindow>;
  /** Place the next X11 tray menu next to the host icon that opened it. */
  expectTrayPopup: (x: number, y: number) => void;
  destroyGuestClient: (clientId: number | string) => void;
  feedFromGuest: (clientId: number | string, buffer: Uint8Array, fds?: WaylandInputFd[]) => void;
  setPushIn: (
    fn: ((clientId: string | number, bytes: Uint8Array, fds?: WaylandGuestFd[]) => void) | null,
  ) => void;
  setGuestPipes: (
    pipes: {
      readonly write: (pipe: number, bytes: Uint8Array) => void;
      readonly close: (pipe: number) => void;
    } | null,
  ) => void;
  hostPipeData: (pipe: number, bytes: Uint8Array) => void;
  hostPipeClose: (pipe: number) => void;
  pointerMove: (x: number, y: number, key?: string) => boolean;
};

/**
 * @property win
 * @property surface
 * @property popup  a popup's view (menus, dropdowns, tooltips), or null.
 * @property pending
 *   Frames received before the window finished mounting (coalesced to the latest).
 *   Set to null once the window's canvas is live.
 * @property [ref] the Greenfield surface (for input forwarding).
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
 * @property [_cfgTimer] timer of the throttled configure.
 * @property [_stopResizeObservation] watches the frame size to drive a per-frame
 *   guest configure during an interactive resize (smooth realtime resize; wireLifecycle).
 * @property [_framedSize] window identity and last accepted "WxH" body size
 *   handed to setBodySize (reframe dedup).
 * @property [_bodySizeRequest] exact body-size request currently applying; a
 *   synchronous nested paint replaces it so stale work cannot commit.
 */
type SurfaceRecord = {
  canvasScale?: number;
  win: WaylandWindow | null;
  surface: WaylandSurfaceView | null;
  popup: WaylandPopupView | null;
  /** Where the popup last showed, in desktop pixels (input mapping). */
  _popupRect?: WaylandRect;
  pending: WaylandSurfaceContent[] | null;
  ref?: WaylandSurfaceRef;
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
  _cfgTimer?: ReturnType<typeof setTimeout>;
  /** Waits for a shell-driven body size to settle before configuring the guest. */
  _shellResizeTimer?: ReturnType<typeof setTimeout>;
  _stopResizeObservation?: () => void;
  _framedSize?: { readonly win: WaylandWindow; readonly framed: string };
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
  /** Latest guest attention state while the desktop window is mounting. */
  _attention?: boolean;
  /** Host position claimed by an X11 tray menu or its submenu. */
  _trayPopupAnchor?: { x: number; y: number; parentLeft?: number };
};

export function createCompositorClipboardHandler(
  host: Pick<
    WaylandWindowHost,
    "readClipboard" | "writeClipboard" | "readClipboardData" | "writeClipboardData"
  >,
  guestFocused: () => boolean,
  send: (command: GreenfieldCommand, transfer?: Transferable[]) => void,
) {
  return {
    read(id: number): Promise<void> {
      if (!guestFocused()) {
        send({ type: "clipboard-data", id, data: null });
        return Promise.resolve();
      }
      const pending: Promise<WaylandClipboardData | null> = host.readClipboardData
        ? host.readClipboardData().catch(() => null)
        : host
            .readClipboard()
            .then((text) => (text !== null ? { text } : null))
            .catch(() => null);
      return pending.then((raw) => {
        // Re-check focus after the async host clipboard read so a window blur
        // during a permission prompt never leaks clipboard bytes to an unfocused guest.
        if (!guestFocused()) {
          send({ type: "clipboard-data", id, data: null });
          return;
        }
        const clean = sanitizeClipboardData(raw);
        if (!clean) {
          send({ type: "clipboard-data", id, data: null });
          return;
        }
        const { payload, transfer } = clipboardDataTransferables(clean);
        send({ type: "clipboard-data", id, data: payload }, transfer);
      });
    },
    write(raw: WaylandClipboardData): Promise<void> {
      if (!guestFocused()) {
        if (wlDebug) console.debug("[wayland] clipboard write from an unfocused guest refused");
        return Promise.resolve();
      }
      const clean = sanitizeClipboardData(raw);
      if (!clean) return Promise.resolve();
      const op = host.writeClipboardData
        ? host.writeClipboardData(clean)
        : clean.text !== undefined
          ? host.writeClipboard(clean.text)
          : Promise.resolve();
      return op.catch((error: unknown) => {
        console.warn("[wayland] clipboard write failed", error);
      });
    },
  };
}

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

async function boot(host: WaylandWindowHost): Promise<WaylandCompositor> {
  if (typeof Worker !== "function")
    throw new Error("Linux GUI windows are not available on this desktop: it cannot start workers");
  const worker = new Worker(new URL("./greenfield-worker.ts", import.meta.url), {
    type: "module",
  });
  const send = (command: GreenfieldCommand, transfer: Transferable[] = []) => {
    worker.postMessage(command, transfer);
  };

  // What wl_output advertises: the desktop. Rootless Xwayland derives the X
  // screen from it and X clamps windows to the screen, so an output that is
  // too small truncates windows; one slightly larger than the visible area
  // (the taskbar is not subtracted) is harmless. Clients cache it at bind
  // time, so a resize re-publishes, coalesced: each publish re-runs
  // Xwayland's RandR screen resize.
  const outputSize = () => {
    const size = viewport();
    return {
      width: Math.max(1, Math.round(size.width)),
      height: Math.max(1, Math.round(size.height)),
    };
  };
  let outputTimer: ReturnType<typeof setTimeout> | undefined;
  onViewportResize(() => {
    if (outputTimer) return;
    outputTimer = setTimeout(() => {
      outputTimer = undefined;
      send({ type: "output-size", ...outputSize() });
    }, 16);
  });

  const events: {
    surfaceCreated?: (surface: WaylandSurfaceRef) => void;
    surfaceContentUpdated?: (surface: WaylandSurfaceRef, content: WaylandSurfaceContent) => void;
    surfaceTitleUpdated?: (surface: WaylandSurfaceRef, title: string) => void;
    surfaceAppIdUpdated?: (surface: WaylandSurfaceRef, appId: string) => void;
    surfaceActivationUpdated?: (surface: WaylandSurfaceRef, active: boolean) => void;
    surfaceAttentionRequested?: (surface: WaylandSurfaceRef, requested: boolean) => void;
    surfaceFocusRequested?: (surface: WaylandSurfaceRef) => void;
    surfaceDecorationModeUpdated?: (surface: WaylandSurfaceRef, mode: "client" | "server") => void;
    surfaceMoveRequested?: (surface: WaylandSurfaceRef) => void;
    surfaceMaximizeRequested?: (surface: WaylandSurfaceRef, maximized: boolean) => void;
    surfaceMinimizeRequested?: (surface: WaylandSurfaceRef) => void;
    surfaceSizeLimitsUpdated?: (
      surface: WaylandSurfaceRef,
      limits: NonNullable<SurfaceRecord["_sizeLimits"]>,
    ) => void;
    surfaceResizeRequested?: (surface: WaylandSurfaceRef, edges: number) => void;
    surfaceDestroyed?: (surface: WaylandSurfaceRef) => void;
  } = {};

  // The single server→guest sink (the kernel's `pushIn`), installed once the
  // kernel is up. Every message Greenfield emits for a guest client — replies,
  // configures, input, frame callbacks, buffer releases and server→client fds
  // (the keymap) — goes through it to the IN vring, which wakes the guest.
  let pushIn:
    | ((clientId: string | number, bytes: Uint8Array, fds?: WaylandGuestFd[]) => void)
    | null = null;
  let guestPipes: Parameters<WaylandCompositor["setGuestPipes"]>[0] = null;

  // The pointer Greenfield shows: one for the seat, shown over the surface
  // the pointer is on (each view keeps the last one it was given, so moving
  // to another surface shows it there).
  let cursor: WaylandCursor = { name: "default" };
  let cursorTarget: SurfaceRecord | null = null;
  const viewOf = (record: SurfaceRecord) => record.surface ?? record.popup;
  const showCursor = (next: WaylandCursor) => {
    cursor = next;
    if (cursorTarget && !cursorTarget.destroying) viewOf(cursorTarget)?.setCursor(cursor);
  };

  // surfaceKey ("<clientId>:<surfaceId>") → SurfaceRecord. Declared before
  // the worker can talk: its start-up clipboard read arrives before `ready`.
  const surfaces: Map<string, SurfaceRecord> = new Map();
  /** Whether a Linux window is the desktop's active window. */
  const guestFocused = () => {
    for (const record of surfaces.values())
      if (record.win && !record.destroying && host.frameState(record.win).active) return true;
    return false;
  };
  const clipboard = createCompositorClipboardHandler(host, guestFocused, send);

  const ready = new Promise<void>((resolve, reject) => {
    worker.onerror = (event: { message: string; preventDefault?(): void }) => {
      event.preventDefault?.();
      reject(new Error(`Wayland compositor worker failed: ${event.message}`));
    };
    worker.onmessage = ({ data }: MessageEvent<GreenfieldEvent>) => {
      switch (data.type) {
        case "ready": {
          resolve();
          return;
        }
        case "failed": {
          reject(new Error(`Wayland compositor failed to start: ${data.message}`));
          return;
        }
        case "notify": {
          console.warn("[greenfield]", data.variant, data.message);
          return;
        }
        case "cursor": {
          showCursor(
            "name" in data.cursor
              ? { name: data.cursor.name }
              : {
                  image: {
                    width: data.cursor.width,
                    height: data.cursor.height,
                    data: data.cursor.data,
                  },
                  hotspotX: data.cursor.hotspotX,
                  hotspotY: data.cursor.hotspotY,
                },
          );
          return;
        }
        case "log": {
          console.debug("[linux-wl] worker", data.text);
          return;
        }
        case "push-in":
          if (!pushIn) {
            console.warn(
              `[wayland] server→client (${String(data.bytes.length)}B, ${String(data.fds?.length ?? 0)} fd) but no pushIn sink yet; dropping`,
            );
            return;
          }
          if (wlDebug)
            console.debug(`[wayland] pushIn client=${data.clientId} ${String(data.bytes.length)}B`);
          pushIn(data.clientId, data.bytes, data.fds);
          return;
        case "guest-pipe-write":
          return guestPipes?.write(data.pipe, data.bytes);
        case "guest-pipe-close":
          return guestPipes?.close(data.pipe);
        // The clipboard crosses only while the user is in a Linux window.
        case "clipboard-read":
          return void clipboard.read(data.id);
        case "clipboard-write":
          return void clipboard.write(data.data);
        case "surface-created":
          return events.surfaceCreated?.(data.surface);
        case "frame-drawn": {
          const record = surfaces.get(surfaceKey(data.surface));
          if (record) viewOf(record)?.committed();
          return;
        }
        case "surface-content":
          return events.surfaceContentUpdated?.(data.surface, data.content);
        case "surface-title":
          return events.surfaceTitleUpdated?.(data.surface, data.title);
        case "surface-app-id":
          return events.surfaceAppIdUpdated?.(data.surface, data.appId);
        case "surface-activation":
          return events.surfaceActivationUpdated?.(data.surface, data.active);
        case "surface-attention-requested":
          return events.surfaceAttentionRequested?.(data.surface, data.requested);
        case "surface-focus-requested":
          return events.surfaceFocusRequested?.(data.surface);
        case "surface-decoration-mode":
          return events.surfaceDecorationModeUpdated?.(data.surface, data.mode);
        case "surface-move-requested":
          return events.surfaceMoveRequested?.(data.surface);
        case "surface-maximize-requested":
          return events.surfaceMaximizeRequested?.(data.surface, data.maximized);
        case "surface-minimize-requested":
          return events.surfaceMinimizeRequested?.(data.surface);
        case "surface-size-limits":
          return events.surfaceSizeLimitsUpdated?.(data.surface, data.limits);
        case "surface-resize-requested":
          return events.surfaceResizeRequested?.(data.surface, data.edges);
        case "surface-destroyed":
          return events.surfaceDestroyed?.(data.surface);
      }
    };
  });
  send({
    type: "boot",
    root: new URL("../../../../", import.meta.url).href,
    ...(({ width, height }) => ({ outputWidth: width, outputHeight: height }))(outputSize()),
    debug: wlDebug || sizeTracing(),
    trace: wlTrace,
    pixelDebug: readLocalStorage("yore.linux.wlPixelDebug") === "1",
  });
  try {
    await ready;
  } catch (error) {
    worker.terminate();
    throw error;
  }

  // key → { title?, appId? }. Greenfield emits surfaceTitleUpdated /
  // surfaceAppIdUpdated as the client's set_title / set_app_id requests arrive,
  // which is BEFORE the toplevel role triggers surfaceCreated — so when the title
  // lands there's no surface record (or window) yet. Stash it here so a titled
  // client mounts with its real caption. Untitled surfaces do not fall back to
  // "Wayland"; they stay unmapped until a real buffer arrives, then map with
  // noTaskButton (see map-policy.ts).
  /** @type {Map<string, { title?: string, appId?: string }>} */
  const titleMeta: Map<string, { title?: string; appId?: string }> = new Map();
  function bindCanvas(record: SurfaceRecord, width: number, height: number) {
    const view = viewOf(record);
    const surface = record.ref;
    if (!view || !surface) return;
    const scale = view.scale();
    if (record.canvasScale === scale) return;
    if (record.canvasScale !== undefined) {
      record.canvasScale = scale;
      send({ type: "canvas-scale", surface, scale });
      return;
    }
    const transfer = view.transfer(width, height, () => {
      send({ type: "frame-due", surface });
    });
    postCanvasToWorker(worker, transfer, {
      type: "bind-canvas",
      surface,
      scale,
      displayPaced: transfer.displayPaced,
    });
    record.canvasScale = scale;
  }
  const keyOf = surfaceKey;
  const metaFor = (key: string) => {
    let m = titleMeta.get(key);
    if (!m) titleMeta.set(key, (m = {}));
    return m;
  };
  const clientTitle = (key: string) => clientDisplayTitle(titleMeta.get(key));
  let pendingTrayPopup: { x: number; y: number; expires: number } | null = null;

  function placeTrayPopup(record: SurfaceRecord) {
    if (!record.win || !record._trayPopupAnchor) return;
    const { width, height } = record.win.frame();
    const area = host.workingArea();
    const { x, y, parentLeft } = record._trayPopupAnchor;
    record.win.setFrame({
      left: Math.max(
        0,
        Math.min(
          area.width - width,
          parentLeft === undefined ? x - 12 : x + width <= area.width ? x : parentLeft - width,
        ),
      ),
      top: Math.max(
        0,
        Math.min(area.height - height, parentLeft === undefined ? y - height - 8 : y - 16),
      ),
    });
  }

  function traySubmenuAnchor(clientId: string | number | undefined) {
    if (clientId === undefined) return null;
    for (const record of [...surfaces.values()].reverse()) {
      if (!record._trayPopupAnchor || !record.win || record.clientId !== clientId) continue;
      const frame = record.win.frame();
      if (
        lastPointer.x >= frame.left &&
        lastPointer.x < frame.left + frame.width &&
        lastPointer.y >= frame.top &&
        lastPointer.y < frame.top + frame.height
      ) {
        return { x: frame.left + frame.width, y: lastPointer.y, parentLeft: frame.left };
      }
    }
    return null;
  }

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
  // Latest pointer position in desktop coords, from the guest's own windows
  // and popups: a move or resize the guest asks for (xdg_toplevel.move /
  // resize) follows a press on one of them. A CSD window has no desktop
  // titlebar to drag, so its drag starts here.
  const lastPointer = { x: 0, y: 0 };
  const notePointer = (ev: { clientX: number; clientY: number }, record?: SurfaceRecord) => {
    lastPointer.x = ev.clientX;
    lastPointer.y = ev.clientY;
    if (record && record !== cursorTarget) {
      cursorTarget = record;
      viewOf(record)?.setCursor(cursor);
    }
  };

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
    const csd = !!record._trayPopupAnchor || csdFor(key, record);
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
        if (record._attention) host.setAttention(win, true);
        if (record._sizeLimits) win.setContentSizeLimits(record._sizeLimits);
        wireInput(record);
        wireLifecycle(record);
        watchFocus(record);
        // Drain any frames that arrived before the window finished mounting.
        const pending = record.pending;
        record.pending = null;
        if (pending) for (const content of pending) paintSurface(record, content, host, bindCanvas);
        placeTrayPopup(record);
      })
      .catch((e: unknown) => {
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
      popup: null,
      pending: [],
      ref: compositorSurface,
      clientId: compositorSurface.client,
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
    const { surface, ref } = record;
    if (!surface || !ref) return;
    const toButtonCode = (b: number) => (b === 0 || b === 1 || b === 2 ? b : null);
    surface.onPointer((ev) => {
      notePointer(ev, record);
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
        send({ type: "pointer-motion", surface: ref, x: p.x, y: p.y });
        return;
      }

      // A press lands where it is: a tap (touch, pen, a synthesized click)
      // comes with no motion before it, so the position goes first.
      const pressAt = () => {
        const p = surfaceCoords(record, ev);
        if (p) send({ type: "pointer-motion", surface: ref, x: p.x, y: p.y });
      };
      if (ev.phase === "down") {
        surface.focus();
        const code = toButtonCode(ev.button);
        if (code === null) return;
        surface.capturePointer(ev.pointerId);
        pressAt();
        send({ type: "pointer-button", surface: ref, button: code, released: false });
        return;
      }
      if (ev.phase !== "up") {
        if (ev.phase === "leave") send({ type: "pointer-leave", surface: ref });
        return;
      }
      const code = toButtonCode(ev.button);
      record._moving = false; // end any interactive move on release
      if (record._resizing) {
        // End the interactive resize and send a final, un-throttled configure at the
        // settled size so the guest lands exactly on the released window size.
        record._resizing = false;
        clearTimeout(record._cfgTimer);
        record._cfgTimer = undefined;
        // Final configure with resizing=false: ends the guest's resize interaction (so its
        // resize cursor resets) and lands it exactly on the released window size.
        if (record.win) {
          // A client-decorated window has no chrome: its frame is its body.
          const size = record.win.frame();
          configureGuestSize(record, size.width, size.height, false);
        }
      }
      if (code === null) return;
      surface.releasePointer(ev.pointerId);
      pressAt();
      send({ type: "pointer-button", surface: ref, button: code, released: true });
    });
    surface.onKey((ev) => {
      send({ type: "key", code: ev.code, down: ev.kind === "down" });
      return false;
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
  function configureGuestSize(
    record: SurfaceRecord | null | undefined,
    w: number,
    h: number,
    resizing: boolean,
  ) {
    if (!record?.ref) return;
    w = Math.round(w);
    h = Math.round(h);
    if (w < 1 || h < 1) return;
    const last = record._lastCfg;
    if (last && last.w === w && last.h === h && last.resizing === resizing) return;
    record._lastCfg = { w, h, resizing };
    sizeTrace("configure guest", w, h, resizing ? "resizing" : "");
    send({ type: "configure-size", surface: record.ref, width: w, height: h, resizing });
  }

  // Throttled size config: an interactive resize fires pointermove far faster than
  // the guest can repaint, so coalesce to one configure per frame (the latest size).
  function scheduleConfigureGuestSize(
    record: SurfaceRecord,
    w: number,
    h: number,
    resizing: boolean,
  ) {
    record._pendingCfg = { w, h, resizing };
    if (record._cfgTimer) return;
    record._cfgTimer = setTimeout(() => {
      record._cfgTimer = undefined;
      const p = record._pendingCfg;
      record._pendingCfg = null;
      if (p) configureGuestSize(record, p.w, p.h, p.resizing ?? false);
    }, 16);
  }

  // Final configure at the settled body size with resizing=false — ends any
  // interactive-resize state (so a compositor-driven resize the guest was tracking
  // is cleared). The canvas fills the body at this point (the inset is re-applied on
  // the next idle paint), so its rect is the true content size.
  function configureGuestToBody(record: SurfaceRecord | null | undefined) {
    if (!record?.surface) return;
    const rect = record.surface.clientRect();
    sizeTrace("geometry settled; body", rect.width, rect.height);
    configureGuestSize(record, rect.width, rect.height, false);
  }

  // Keyboard focus follows the pc window, including when focus moves to a window
  // this compositor does not own. Hover must not grab it back (see wireInput).
  function watchFocus(record: SurfaceRecord) {
    const win = record.win;
    const ref = record.ref;
    if (!win || !ref) return;
    let wasActive = host.frameState(win).active;
    if (wasActive) send({ type: "activate", surface: ref });
    win.onActiveChange((active) => {
      if (active === wasActive) return;
      wasActive = active;
      if (active) {
        send({ type: "activate", surface: ref });
        return;
      }
      // Switching between two Wayland windows clears the old one before the new
      // one is marked active. Wait a turn, then release only if none remain.
      queueMicrotask(() => {
        if (record.destroying) return;
        for (const other of surfaces.values()) {
          if (other.win && !other.destroying && host.frameState(other.win).active) return;
        }
        send({ type: "deactivate-all" });
      });
    });
  }

  function wireLifecycle(record: SurfaceRecord) {
    const { win } = record;
    if (!win) return;
    // pc-driven resize: when the yore-window resize handle settles at a new size,
    // tell the guest to repaint at the new body size (crisp relayout, not a scaled
    // stale buffer). Skipped while maximized (the maximize handler owns that size).
    // The settle also fires after a move, but the dedup in configureGuestToBody
    // no-ops when the size is unchanged.
    win.onGeometrySettled(() => {
      if (host.frameState(win).maximized) return;
      configureGuestToBody(record);
    });
    // Smooth realtime resize. yore-window resizes its body continuously during a grip
    // drag but only announces a settle at the END, so a settle-only configure
    // makes the guest repaint just once at the end — during the drag pc CSS-stretches a
    // stale buffer. Observe the body's live size instead and, WHILE a resize is in
    // progress (grip or the client's own edge-grab), drive a per-frame (rAF-throttled)
    // configure at the live size so the guest re-renders its buffer each frame.
    //
    // Every other resize the guest did not ask for — a program's setGeometry, a
    // snap, a tile, the desktop's maximize and restore — never settles a gesture,
    // so the guest would keep its old buffer and pc would stretch it to the new
    // body. Once the body has held a size that is not the guest's buffer for
    // SHELL_RESIZE_SETTLE_MS (a maximize animates through a dozen sizes), the
    // guest is told it once (shellResizedBody). A body that matches the buffer —
    // a normal repaint's setBodySize — says nothing, so there's no feedback loop.
    win.onContentResize((width, height) => {
      if (record.destroying) return;
      clearTimeout(record._shellResizeTimer);
      record._shellResizeTimer = undefined;
      if (resizeInProgress(record, host)) {
        const r = record.surface?.clientRect();
        if (r && r.width >= 1 && r.height >= 1) {
          scheduleConfigureGuestSize(record, r.width, r.height, true);
        }
        return;
      }
      // The LAYOUT size this event carries, not the canvas's visual rect: the
      // reveal tilts the frame in 3D, and a 400px-tall body measures ~383px
      // while it settles.
      record._shellResizeTimer = setTimeout(() => {
        record._shellResizeTimer = undefined;
        if (record.destroying) return;
        // resizeInProgress, not host.isResizing alone: a client's own edge-grab
        // is a resize too.
        const size = shellResizedBody(
          record,
          { width, height },
          { isResizing: () => resizeInProgress(record, host) },
        );
        if (!size) return;
        sizeTrace("shell resized body", size.width, size.height);
        // The guest may answer with the buffer it already had (a fixed-size
        // client); forget the framed size so that buffer still reframes the body.
        record._framedSize = undefined;
        configureGuestSize(record, size.width, size.height, false);
      }, SHELL_RESIZE_SETTLE_MS);
    });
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
      if (!record.ref) {
        destroyNow();
        return;
      }
      send({ type: "request-close", surface: record.ref });
      // Safety net: if the client ignores xdg_toplevel.close (wedged, or a
      // silent X11 client with no WM_DELETE_WINDOW), drop THIS pc window
      // after a grace period. Do not closeClient — see (2) above.
      setTimeout(() => {
        if (!record.ref || !surfaces.has(keyOf(record.ref))) return;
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
    // Above every window; each popup stacks above the one before it. No
    // shell shadow: a GTK popup draws its own inside its buffer's margins.
    const popup = host.mountPopup({ stack: surfaces.size });
    /** @type {SurfaceRecord} */
    const record: SurfaceRecord = {
      win: null,
      surface: null,
      popup,
      pending: null,
      ref: undefined,
      isPopup: true,
      parentKey: `${parent.client}:${String(parent.id)}`,
    };
    surfaces.set(key, record);
    return record;
  }

  // A press on the popup goes to the popup surface. Scene pickView cannot see
  // it: the shell positions every window itself, so a click that falls through
  // to the parent would read as an outside click and dismiss the menu.
  function wirePopupInput(record: SurfaceRecord) {
    const popup = record.popup;
    const ref = record.ref;
    if (!popup || !ref || record._popupInput) return;
    record._popupInput = true;
    const local = (ev: { clientX: number; clientY: number }) => {
      const rect = record._popupRect ?? { left: 0, top: 0, width: 1, height: 1 };
      const bw = record._bufW || 1;
      const bh = record._bufH || 1;
      return {
        x: ((ev.clientX - rect.left) / (rect.width || 1)) * bw,
        y: ((ev.clientY - rect.top) / (rect.height || 1)) * bh,
      };
    };
    const motion = (ev: { clientX: number; clientY: number }) => {
      const p = local(ev);
      send({ type: "pointer-motion", surface: ref, x: p.x, y: p.y });
    };
    popup.onPointer((ev) => {
      notePointer(ev, record);
      if (ev.phase === "move") {
        motion(ev);
        return;
      }
      if (ev.phase !== "down" && ev.phase !== "up") return;
      motion(ev);
      if (ev.button > 2) return;
      if (ev.phase === "down") popup.capturePointer(ev.pointerId);
      send({
        type: "pointer-button",
        surface: ref,
        button: ev.button,
        released: ev.phase === "up",
      });
      if (ev.phase === "up") popup.releasePointer(ev.pointerId);
    });
  }

  /**
   * Places a popup at its parent-relative offset, scaled as its parent shows.
   * @param {SurfaceRecord} record
   * @param {{ dx: number, dy: number } | undefined} parent
   */
  function positionPopupOverlay(
    record: SurfaceRecord,
    parent: { dx: number; dy: number } | undefined,
  ) {
    const parentRec = record.parentKey ? surfaces.get(record.parentKey) : undefined;
    const anchor = parentRec?.surface;
    if (!anchor || !record.popup) return;
    const r = anchor.clientRect();
    const backing = anchor.backingSize();
    const bw = parentRec._bufW ?? backing.width;
    const bh = parentRec._bufH ?? backing.height;
    const sx = r.width / (bw || 1); // desktop px per buffer px
    const sy = r.height / (bh || 1);
    const rect = {
      left: r.left + (parent?.dx ?? 0) * sx,
      top: r.top + (parent?.dy ?? 0) * sy,
      width: (record._bufW ?? 1) * sx,
      height: (record._bufH ?? 1) * sy,
    };
    record._popupRect = rect;
    record.popup.place(rect);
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
      const bw = content.width;
      const bh = content.height;
      // Sommelier maps X11 override-redirect menus as independent toplevels,
      // without their X11 root position. A tray right-click is the one event
      // that supplies a precise host anchor. Claim only the next new, compact,
      // untitled surface; the persistent 24px XEmbed manager is excluded.
      if (!record._mapping && !clientTitle(key) && bw >= 64 && bh >= 48 && bw <= 600 && bh <= 600) {
        if (pendingTrayPopup && Date.now() <= pendingTrayPopup.expires) {
          record._trayPopupAnchor = { x: pendingTrayPopup.x, y: pendingTrayPopup.y };
          pendingTrayPopup = null;
        } else {
          // X11 submenus are separate untitled Sommelier toplevels too. Only
          // claim one while the host pointer is actually inside a tray menu
          // belonging to the same Wayland client.
          record._trayPopupAnchor = traySubmenuAnchor(record.clientId) ?? undefined;
        }
      }
      if (shouldMapToplevel({ title: clientTitle(key), bufferWidth: bw, bufferHeight: bh })) {
        mapToplevel(key);
      }
    }
    if (!record.popup && !record.surface) {
      // Window still mounting — queue the latest frame (coalesce to one).
      if (record.pending) record.pending = [content];
      return;
    }
    if (record.isPopup) {
      if (!record.ref) {
        record.ref = compositorSurface;
        wirePopupInput(record);
      }
      paintSurface(record, content, host, bindCanvas);
      positionPopupOverlay(record, content.parent);
      return;
    }
    paintSurface(record, content, host, bindCanvas);
    placeTrayPopup(record);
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

  events.surfaceAttentionRequested = (compositorSurface, requested) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record) return;
    record._attention = requested;
    if (record.win) host.setAttention(record.win, requested);
  };
  events.surfaceFocusRequested = (compositorSurface) => {
    const record = surfaces.get(keyOf(compositorSurface));
    record?.win?.activate();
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
      send({
        type: "configure-size",
        surface: compositorSurface,
        width: wa.width,
        height: wa.height,
      });
    } else {
      if (host.frameState(win).maximized) host.unmaximize(win);
      // 0×0 = "client picks its own size": GTK restores its remembered size and
      // commits; paintSurface then frames the yore-window to it.
      record._lastCfg = null;
      send({ type: "configure-size", surface: compositorSurface, width: 0, height: 0 });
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
      // A popup has no window: just take its view down.
      record.popup?.dispose();
      return;
    }
    if (record.win) {
      // Clear our close-action override first so closeWindow does its plain
      // destroy (the guest is already gone; don't re-route through closeClient).
      host.setCloseAction(record.win, null);
      host.close(record.win);
    }
  };

  // --- the guest wl-wire bridge ----------------------------------------------
  //
  // The guest's virtio_wl device (in the kernel worker) posts a client's
  // outbound wayland bytes here; they go on to the compositor worker, which
  // keeps one Greenfield client per guest ctx (its vfd id). The shm fds are
  // live views over the guest's shared memory, so the compositor reads guest
  // buffers in place. What the server sends back arrives as push-in events
  // (above), delivered to the guest through `pushIn`.

  /**
   * Feed a guest connection's outbound wayland bytes to the compositor. One
   * way: responses come back asynchronously through `pushIn`.
   * @param clientId  the guest ctx vfd_id
   * @param buffer    raw wayland wire bytes (4-byte aligned)
   * @param fds       shm fds as live Uint8Array views over guest memory
   */
  function feedFromGuest(
    clientId: number | string,
    buffer: Uint8Array,
    fds: WaylandInputFd[] = [],
  ) {
    // Greenfield reads the wire as u32 words: copy into a fresh aligned buffer.
    const words = new Uint32Array(Math.ceil(buffer.byteLength / 4));
    new Uint8Array(words.buffer).set(buffer);
    const transfer: Transferable[] = [words.buffer];
    for (const fd of fds) {
      if (typeof ImageBitmap !== "undefined" && fd instanceof ImageBitmap) transfer.push(fd);
    }
    send({ type: "feed", clientId: String(clientId), buffer: words, fds }, transfer);
  }

  // The guest closed a ctx vfd (its Wayland client exited, from a window's ×
  // or by itself). Tear down the Greenfield client and close the windows of
  // its surfaces now, rather than after the close action's safety timeout,
  // so nothing keeps emitting to a dead ctx ("recv for unknown vfd_id").
  function destroyGuestClient(clientId: number | string) {
    const key = String(clientId);
    send({ type: "close-client", clientId: key });
    // Deleting the current entry during Map for-of iteration is safe per spec.
    for (const [k, rec] of surfaces) {
      if (String(rec.clientId) !== key) continue;
      surfaces.delete(k);
      titleMeta.delete(k);
      rec.destroying = true;
      rec._stopResizeObservation?.();
      if (rec.isPopup) rec.popup?.dispose();
      else if (rec.win) {
        host.setCloseAction(rec.win, null); // plain destroy; the guest is already gone
        host.close(rec.win);
      }
    }
  }

  const compositor: WaylandCompositor = {
    destroyGuestClient,
    expectTrayPopup(x, y) {
      pendingTrayPopup = { x, y, expires: Date.now() + 5000 };
    },
    windows() {
      const out = new Map();
      for (const [key, rec] of surfaces) if (rec.win) out.set(key, rec.win);
      return out;
    },
    feedFromGuest,
    setPushIn(
      fn: ((clientId: string | number, bytes: Uint8Array, fds?: WaylandGuestFd[]) => void) | null,
    ) {
      pushIn = fn;
      if (wlDebug) console.debug(`[wayland] setPushIn installed=${String(!!fn)}`);
    },
    setGuestPipes(pipes) {
      guestPipes = pipes;
    },
    hostPipeData(pipe, bytes) {
      send({ type: "host-pipe-data", pipe, bytes });
    },
    hostPipeClose(pipe) {
      send({ type: "host-pipe-close", pipe });
    },
    /** Forward pointer motion to a guest surface (input + nudges a repaint).
     *  Targets the first mapped surface if no key given. */
    pointerMove(x: number, y: number, key?: string) {
      for (const [k, rec] of surfaces) {
        if (key && k !== key) continue;
        if (!rec.ref) continue;
        // Activate first: Wayland delivers pointer events to the focused
        // surface only. A client that repaints on motion then commits.
        send({ type: "activate", surface: rec.ref });
        send({ type: "pointer-motion", surface: rec.ref, x, y });
        return true;
      }
      return false;
    },
  };
  return compositor;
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
  if (sizeTracing()) console.debug("[linux-wl] chrome", { csd, title: win.label() });
}

function paintSurface(
  record: SurfaceRecord,
  content: WaylandSurfaceContent,
  host: WaylandWindowHost,
  bindCanvas: (record: SurfaceRecord, width: number, height: number) => void,
) {
  const { width: w, height: h } = content;
  const { popup, surface } = record;
  if (!surface && !popup) return;
  const started = content.contentStartedAt === undefined ? undefined : performance.now();
  surface?.setBacking(w, h);
  if (content.data) {
    (surface ?? popup)?.blitPixels({ width: w, height: h, data: content.data });
  } else {
    bindCanvas(record, w, h);
  }
  if (started !== undefined && content.contentStartedAt !== undefined) {
    const end = performance.now();
    console.debug(
      "[linux-wl-pixels]",
      JSON.stringify({
        width: w,
        height: h,
        transferredBytes: content.data?.byteLength ?? 0,
        shellBlitMs: end - started,
        contentToShellMs: performance.timeOrigin + end - content.contentStartedAt,
      }),
    );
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

// True while THIS surface's yore-window is being interactively resized — either the
// client-edge path (xdg_toplevel.resize → record._resizing) or pc's own grip on a
// server-decorated window (yore-window stamps the global resizing-window for the drag).
// While it holds, the pointer owns the window size: the shell must not reframe the
// window from an incoming buffer, and the guest is driven to repaint at the live size.
function resizeInProgress(record: SurfaceRecord, host: WaylandWindowHost) {
  return !!record._resizing || (!!record.win && host.isResizing(record.win));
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
  const { win, surface } = record;
  if (!win || !surface || record.isPopup) return;
  // The window shows the WHOLE buffer, 1:1. Cropping it to the shadow-excluded
  // geometry rect (#143) dropped a GTK CSD app's own border and drop shadow,
  // which it paints in the buffer margin outside that rect; a real compositor
  // composites the whole buffer and uses the geometry only for resize/snap.
  void geometry;
  // The shell owns the size during maximize (fills the work area) or an
  // interactive resize (the pointer drives it, and the guest is told to repaint
  // at that size each frame — see wireLifecycle). Leave the buffer as it is.
  const shellOwnsSize = host.frameState(win).maximized || resizeInProgress(record, host);
  if (shellOwnsSize) return;
  const bodyW = bw;
  const bodyH = bh;
  sizeTrace("frame to buffer", bodyW, bodyH);
  // Reframe once per accepted target-size change (not per frame) so it never
  // fights a later user resize.
  applyWaylandBodySize(record, Number(bodyW), Number(bodyH), {
    setBodySize: host.setBodySize,
    isMaximized: (window) => host.frameState(window).maximized,
    isResizing: (window) => !!record._resizing || host.isResizing(window),
  });
}
