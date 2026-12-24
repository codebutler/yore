import {
  canvasWorkerPresented,
  postCanvasToWorker,
} from "../../../platform/canvas-worker-bridge.ts";
import { computeResizeGeometry } from "../../../platform/vendors/wayland/resize.ts";
import {
  applyWaylandBodySize,
  shellResizedBody,
  type WaylandReframeRecord,
} from "../../../platform/vendors/wayland/window-body-size.ts";
import { waylandWindowHost } from "./wayland-window-host.ts";
import {
  clipboardDataTransferables,
  sanitizeClipboardData,
  type WaylandClipboardData,
} from "../../../platform/vendors/wayland/clipboard.ts";
import type {
  WaylandMountedWindow,
  WaylandPopupView,
  WaylandSurfaceView,
  WaylandRect,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../platform/vendors/wayland/contract.ts";
import type { WlToPage, PageToWl } from "../../../platform/vendors/unkernel/wayland-protocol.ts";

interface Popup {
  view: WaylandPopupView;
  parent: string;
  x: number;
  y: number;
  rect: WaylandRect;
}

/** A guest X11 menu opened from the desktop tray: where it goes once its
 * first frame gives its size. */
interface TrayAnchor {
  x: number;
  y: number;
  /** Set for a submenu: the left edge of the menu it opened from. */
  parentLeft?: number;
}

export interface UnkernelWayland {
  (): void;
  /**
   * A guest tray icon was right-clicked at desktop (x, y). Rootless X11
   * menus reach Wayland as plain toplevels with no position, so the next
   * toplevel within a few seconds whose first frame is menu-sized is placed
   * there, without a desktop frame or task button (nix-wasm's compositor
   * does the same). Other windows that open meanwhile leave the hint alone.
   */
  expectTrayPopup(x: number, y: number): void;
}

const TRAY_POPUP_MS = 5000;
const SHELL_RESIZE_SETTLE_MS = 120;
const isMenuSized = (width: number, height: number) =>
  width >= 64 && height >= 48 && width <= 600 && height <= 600;

interface ToplevelSizeRecord extends WaylandReframeRecord<WaylandWindow> {
  shellResizeTimer?: ReturnType<typeof setTimeout>;
}

export function attachUnkernelWayland(
  port: MessagePort,
  host: WaylandWindowHost = waylandWindowHost,
): UnkernelWayland {
  const windows = new Map<string, WaylandMountedWindow>();
  const sizeRecords = new Map<string, ToplevelSizeRecord>();
  const dismissing = new Set<string>();
  const popups = new Map<string, Popup>();
  let hovered = "",
    closed = false;
  const isClosed = () => closed;
  const send = (msg: PageToWl, transfer: Transferable[] = []) => {
    if (closed) return;
    if (transfer.length) port.postMessage(msg, transfer);
    else port.postMessage(msg);
  };
  const bindings = new Map<string, { token: ReturnType<WaylandSurfaceView["transfer"]> }>();
  const stopPresentation = new Map<string, () => void>();
  const limits = new Map<string, Extract<WlToPage, { w: "size-limits" }>>();
  const attention = new Set<string>();
  const fullscreenState = new Map<
    string,
    { frame: WaylandRect; maximized: boolean; clientDecorated: boolean }
  >();
  const clientDecoratedState = new Map<string, boolean>();
  const unmappedPositions = new Map<string, { left: number; top: number }>();
  let cancelFrame: (() => void) | undefined;
  let previousVisible = "";
  let shown = new Set<string>();
  let dueIds: string[] = [];
  let lastPress: { id: string; x: number; y: number } | undefined;
  let pendingTray: { x: number; y: number; expires: number } | undefined;
  const anchors = new Map<string, TrayAnchor & { placed: boolean }>();
  const lastPointer = { x: 0, y: 0 };
  // For a toplevel whose first frame is menu-sized: the tray hint, or for a
  // submenu the tray menu of the same client the pointer is in. A window of
  // any other size never consumes the hint.
  function claimTrayAnchor(id: string, width?: number, height?: number): TrayAnchor | undefined {
    if (width === undefined || height === undefined || !isMenuSized(width, height))
      return undefined;
    if (pendingTray && Date.now() > pendingTray.expires) pendingTray = undefined;
    if (pendingTray) {
      const { x, y } = pendingTray;
      pendingTray = undefined;
      return { x, y };
    }
    const client = id.slice(0, id.indexOf("-") + 1);
    for (const [other, anchor] of [...anchors].reverse()) {
      const item = windows.get(other);
      if (!other.startsWith(client) || !anchor.placed || !item) continue;
      const f = item.window.frame();
      if (
        lastPointer.x >= f.left &&
        lastPointer.x < f.left + f.width &&
        lastPointer.y >= f.top &&
        lastPointer.y < f.top + f.height
      )
        return { x: f.left + f.width, y: lastPointer.y, parentLeft: f.left };
    }
    return undefined;
  }
  function placeTrayPopup(item: WaylandMountedWindow, anchor: TrayAnchor) {
    const { width, height } = item.window.frame();
    const area = host.workingArea();
    const { x, y, parentLeft } = anchor;
    const left =
      parentLeft === undefined ? x - 12 : x + width <= area.width ? x : parentLeft - width;
    const top = parentLeft === undefined ? y - height - 8 : y - 16;
    item.window.setFrame({
      left: Math.max(0, Math.min(area.width - width, left)),
      top: Math.max(0, Math.min(area.height - height, top)),
    });
  }
  let grab:
    | {
        id: string;
        edges: number;
        start: WaylandRect;
        chromeW: number;
        chromeH: number;
        x: number;
        y: number;
      }
    | undefined;
  function ownerWindow(id: string): WaylandMountedWindow | undefined {
    let cur: string | undefined = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const win = windows.get(cur);
      if (win) return win;
      cur = popups.get(cur)?.parent;
    }
    return undefined;
  }
  // Nothing here runs per display frame. Visibility is recomputed when a
  // window's presentation may have changed (minimize, desktop switch, roll
  // up, show) and sent only when it differs; a display-paced surface's frame
  // callbacks go to the worker as they come due, coalesced per frame. A
  // surface the browser presents itself is paced by the worker's own clock.
  function refreshVisibility() {
    cancelFrame = undefined;
    if (closed) return;
    const visible: string[] = [];
    for (const [id, binding] of bindings) {
      const owner = ownerWindow(id);
      if (owner && (canvasWorkerPresented(binding.token) ?? host.isPresented(owner.window)))
        visible.push(id);
    }
    const key = visible.join(",");
    if (key === previousVisible) return;
    previousVisible = key;
    shown = new Set(visible);
    send({ w: "visible", ids: visible });
  }
  function visibilityChanged() {
    cancelFrame ??= host.presentationFrame(refreshVisibility);
  }
  function frameDue(id: string) {
    // A due proves the compositor presents the surface.
    if (!shown.has(id)) visibilityChanged();
    if (!dueIds.length)
      queueMicrotask(() => {
        const ids = dueIds;
        dueIds = [];
        send({ w: "due", ids });
      });
    if (!dueIds.includes(id)) dueIds.push(id);
  }
  function bind(
    id: string,
    view: WaylandSurfaceView | WaylandPopupView,
    width: number,
    height: number,
  ) {
    if (bindings.has(id)) return;
    const token = view.transfer(width, height, () => {
      if (bindings.has(id)) frameDue(id);
    });
    bindings.set(id, { token });
    postCanvasToWorker(port, token, { w: "bind", id, displayPaced: token.displayPaced });
    visibilityChanged();
  }
  function dismiss(except?: string) {
    for (const id of Array.from(popups.keys()).reverse()) {
      if (id === except) break;
      if (!dismissing.has(id)) {
        dismissing.add(id);
        send({ w: "popup-dismiss", id });
      }
    }
  }
  function clearAttention(id: string, win = windows.get(id)?.window) {
    if (attention.delete(id) && win) host.setAttention(win, false);
  }
  function destroy(id: string) {
    for (const [child, p] of popups) if (p.parent === id) destroy(child);
    popups.get(id)?.view.dispose();
    popups.delete(id);
    dismissing.delete(id);
    bindings.delete(id);
    stopPresentation.get(id)?.();
    stopPresentation.delete(id);
    visibilityChanged();
    limits.delete(id);
    const wasAnchor = anchors.delete(id);
    fullscreenState.delete(id);
    clientDecoratedState.delete(id);
    const sizeRec = sizeRecords.get(id);
    if (sizeRec) {
      sizeRec.destroying = true;
      clearTimeout(sizeRec.shellResizeTimer);
      sizeRec.shellResizeTimer = undefined;
      sizeRecords.delete(id);
    }
    if (grab?.id === id) grab = undefined;
    const item = windows.get(id);
    if (item) {
      if (!wasAnchor) {
        const f = item.window.frame();
        unmappedPositions.set(id, { left: f.left, top: f.top });
      }
      windows.delete(id);
      clearAttention(id, item.window);
      host.setCloseAction(item.window, null);
      item.surface.dispose();
      host.close(item.window);
    } else {
      attention.delete(id);
    }
  }
  function place(p: Popup, width = p.rect.width, height = p.rect.height) {
    const parent = windows.get(p.parent)?.surface.clientRect() ?? popups.get(p.parent)?.rect;
    if (parent) {
      const area = host.workingArea();
      const left = Math.max(0, Math.min(Math.max(0, area.width - width), parent.left + p.x));
      const top = Math.max(0, Math.min(Math.max(0, area.height - height), parent.top + p.y));
      p.rect = { left, top, width, height };
      p.view.place(p.rect);
    }
  }
  function input(id: string, view: WaylandSurfaceView | WaylandPopupView, rect: () => WaylandRect) {
    let buttons = 0;
    view.onPointer((e) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
      const r = rect();
      const backing = windows.get(id)?.surface.backingSize() ?? r;
      const x = ((e.clientX - r.left) * backing.width) / Math.max(1, r.width);
      const y = ((e.clientY - r.top) * backing.height) / Math.max(1, r.height);
      const item = windows.get(id);
      if (grab?.id === id && e.phase === "move" && item) {
        const dx = e.clientX - grab.x,
          dy = e.clientY - grab.y;
        const g = grab.start;
        if (grab.edges) {
          const limit = limits.get(id);
          const next = computeResizeGeometry(
            { ...g, w: g.width, h: g.height },
            grab.edges,
            dx,
            dy,
            {
              w: (limit?.minWidth || 60) + grab.chromeW,
              h: (limit?.minHeight || 60) + grab.chromeH,
            },
            {
              w: limit?.maxWidth ? limit.maxWidth + grab.chromeW : undefined,
              h: limit?.maxHeight ? limit.maxHeight + grab.chromeH : undefined,
            },
          );
          item.window.setFrame({
            left: Math.round(next.left),
            top: Math.round(next.top),
            width: Math.round(next.w),
            height: Math.round(next.h),
          });
          send({
            w: "resize",
            id,
            width: Math.max(1, Math.round(next.w - grab.chromeW)),
            height: Math.max(1, Math.round(next.h - grab.chromeH)),
          });
        } else item.window.setFrame({ left: g.left + dx, top: g.top + dy });
        return;
      }
      if (e.phase === "leave") {
        send({ w: "leave", id });
        hovered = "";
        return;
      }
      hovered = id;
      const bit = [1, 4, 2, 8, 16][e.button] ?? 0;
      if (e.phase === "down") {
        lastPress = { id, x: e.clientX, y: e.clientY };
        dismiss(id);
        buttons |= bit;
        view.capturePointer(e.pointerId);
        const target = windows.get(id);
        if (target) {
          clearAttention(id, target.window);
          target.surface.focus();
          send({ w: "focus", id });
        }
      }
      if (e.phase === "up" || e.phase === "cancel") {
        grab = undefined;
        lastPress = undefined;
        buttons = e.phase === "cancel" ? 0 : buttons & ~bit;
        view.releasePointer(e.pointerId);
      }
      send({
        w: "pointer",
        id,
        x,
        y,
        buttons,
        kind:
          e.phase === "down" ? "down" : e.phase === "up" || e.phase === "cancel" ? "up" : "move",
      });
    });
    view.onWheel?.((dx, dy, x, y) => {
      const r = rect();
      const size = windows.get(id)?.surface.backingSize() ?? r;
      send({
        w: "pointer",
        id,
        x: ((x - r.left) * size.width) / Math.max(1, r.width),
        y: ((y - r.top) * size.height) / Math.max(1, r.height),
        buttons,
        kind: "wheel",
        dx,
        dy,
      });
    });
  }
  async function receive(m: WlToPage) {
    if (closed) return;
    if (m.w === "selection") {
      const activeWaylandWindow = Array.from(windows.values()).some(
        (v) => host.frameState(v.window).active,
      );
      const allowDesktopWrite =
        activeWaylandWindow || (Boolean(m.dataControl) && Boolean(host.isLinuxSessionActive?.()));
      if (allowDesktopWrite) {
        const clean = sanitizeClipboardData({ text: m.text, html: m.html, mimes: m.mimes });
        if (!clean) return;
        if (host.writeClipboardData) await host.writeClipboardData(clean);
        else if (clean.text !== undefined) await host.writeClipboard(clean.text);
      }
      return;
    }
    if (m.w === "cursor") {
      (windows.get(hovered)?.surface ?? popups.get(hovered)?.view)?.setCursor(m);
      return;
    }
    const id = m.id;
    if (m.w === "open") {
      if (m.kind === "popup") {
        if (!m.parent || (!windows.has(m.parent) && !popups.has(m.parent))) return;
        const existing = popups.get(id);
        const p = existing ?? {
          view: host.mountPopup({ stack: popups.size }),
          parent: m.parent,
          x: 0,
          y: 0,
          rect: { left: 0, top: 0, width: 1, height: 1 },
        };
        p.x = m.x ?? 0;
        p.y = m.y ?? 0;
        popups.set(id, p);
        place(p);
        if (!existing) {
          input(id, p.view, () => p.rect);
          p.view.onOutsidePress?.((x, y) => {
            const hit = Array.from(popups)
              .reverse()
              .find(([, popup]) => {
                const r = popup.rect;
                return x >= r.left && y >= r.top && x < r.left + r.width && y < r.top + r.height;
              });
            dismiss(hit?.[0]);
          });
        }
      } else if (!windows.has(id)) {
        if (!windows.size) send({ w: "output", ...host.workingArea() });
        const anchor = claimTrayAnchor(id, m.width, m.height);
        const clientDecorated = anchor ? true : (m.clientDecorated ?? false);
        const item = await host.mountToplevel({
          app: "linux",
          instanceKey: "debian-" + id,
          title: m.title ?? "",
          clientDecorated,
          hideFromTaskbar: anchor ? true : !m.title,
        });
        if (anchor) anchors.set(id, { ...anchor, placed: false });
        const { window: frame, surface } = item;
        if (isClosed()) {
          attention.delete(id);
          surface.dispose();
          host.close(frame);
          return;
        }
        windows.set(id, item);
        clientDecoratedState.set(id, clientDecorated);
        const remappedFrom = m.remap && !anchor ? unmappedPositions.get(id) : undefined;
        unmappedPositions.delete(id);
        if (remappedFrom) frame.setFrame(remappedFrom);
        const sizeRec: ToplevelSizeRecord = { win: frame };
        sizeRecords.set(id, sizeRec);
        const resizeInProgress = () =>
          host.isResizing(frame) || (grab?.id === id && Boolean(grab.edges));
        stopPresentation.set(id, host.onPresentationChange(frame, visibilityChanged));
        input(id, surface, surface.clientRect);
        host.setCloseAction(frame, () => {
          clearAttention(id, frame);
          send({ w: "close", id });
        });
        const focus = () => {
          clearAttention(id, frame);
          surface.focus();
          send({ w: "focus", id });
          const readHostClipboard: Promise<WaylandClipboardData | null> = host.readClipboardData
            ? host.readClipboardData()
            : host.readClipboard().then((text) => (text !== null ? { text } : null));
          void readHostClipboard
            .then((raw) => {
              if (!windows.has(id) || !host.frameState(frame).active) return;
              const clean = sanitizeClipboardData(raw);
              if (!clean) return;
              const { payload, transfer } = clipboardDataTransferables(clean);
              send({ w: "selection", ...payload }, transfer);
            })
            .catch(() => {});
        };
        frame.onActiveChange((active) => {
          if (active) focus();
          else {
            send({ w: "blur", id });
            dismiss();
          }
        });
        if (host.frameState(frame).active) {
          attention.delete(id);
          focus();
        } else if (attention.has(id) && !anchors.has(id)) {
          host.setAttention(frame, true);
        }
        surface.onKey((e) => {
          send({ w: "key", id, code: e.code, key: e.key, down: e.kind === "down" });
          return false;
        });
        frame.onGeometrySettled(() => {
          clearTimeout(sizeRec.shellResizeTimer);
          sizeRec.shellResizeTimer = undefined;
          const rect = surface.clientRect();
          const width = Math.round(rect.width);
          const height = Math.round(rect.height);
          const left = Math.round(rect.left);
          const top = Math.round(rect.top);
          send({ w: "position", id, x: left, y: top });
          const backing = surface.backingSize();
          if (width > 0 && height > 0 && (width !== backing.width || height !== backing.height)) {
            sizeRec._framedSize = undefined;
            send({ w: "resize", id, width, height });
          }
          for (const p of popups.values()) place(p);
        });
        frame.onContentResize((width, height) => {
          if (sizeRec.destroying || sizeRec._bufW === undefined || sizeRec._bufH === undefined)
            return;
          clearTimeout(sizeRec.shellResizeTimer);
          sizeRec.shellResizeTimer = undefined;
          if (resizeInProgress()) return;
          sizeRec.shellResizeTimer = setTimeout(() => {
            sizeRec.shellResizeTimer = undefined;
            if (sizeRec.destroying) return;
            const size = shellResizedBody(
              sizeRec,
              { width, height },
              { isResizing: resizeInProgress },
            );
            if (!size) return;
            // Forget the framed size so if a fixed-size client declines the
            // configure and re-commits its existing buffer, its acked commit
            // reframes the host window back to 1:1 instead of stretching.
            sizeRec._framedSize = undefined;
            send({ w: "resize", id, width: size.width, height: size.height });
            for (const p of popups.values()) place(p);
          }, SHELL_RESIZE_SETTLE_MS);
        });
      }
      return;
    }
    const item = windows.get(id),
      popup = popups.get(id);
    switch (m.w) {
      case "drawn":
        (item?.surface ?? popup?.view)?.committed();
        break;
      case "size-limits":
        limits.set(id, m);
        item?.window.setContentSizeLimits({
          minWidth: m.minWidth,
          minHeight: m.minHeight,
          maxWidth: m.maxWidth,
          maxHeight: m.maxHeight,
        });
        break;
      case "decoration": {
        // A tray menu stays frameless.
        if (anchors.has(id)) break;
        clientDecoratedState.set(id, m.clientDecorated);
        const fs = fullscreenState.get(id);
        if (fs) {
          fs.clientDecorated = m.clientDecorated;
          break;
        }
        item?.window.setClientDecorated(m.clientDecorated);
        item?.surface.setDragBlocked(m.clientDecorated);
        break;
      }
      case "minimize":
        if (item && m.on) host.minimize(item.window);
        else if (item && !host.frameState(item.window).active) item.window.activate();
        break;
      case "attention":
        if (anchors.has(id)) break;
        if (m.on) attention.add(id);
        else attention.delete(id);
        if (item) host.setAttention(item.window, m.on);
        break;
      case "focus-request":
        item?.window.activate();
        break;
      case "maximize":
        if (item && !fullscreenState.has(id)) {
          const state = host.frameState(item.window);
          if (m.on && !state.maximized) host.maximize(item.window);
          else if (!m.on && state.maximized) host.unmaximize(item.window);
        }
        break;
      case "fullscreen":
        if (item) {
          if (m.on && !fullscreenState.has(id)) {
            const state = host.frameState(item.window);
            fullscreenState.set(id, {
              frame: item.window.frame(),
              maximized: state.maximized,
              clientDecorated: clientDecoratedState.get(id) ?? false,
            });
            if (state.maximized) host.unmaximize(item.window);
            item.window.setClientDecorated(true);
            item.surface.setDragBlocked(true);
            const area = host.workingArea();
            item.window.setFrame({ left: 0, top: 0, width: area.width, height: area.height });
            send({ w: "resize", id, width: area.width, height: area.height });
          } else if (!m.on) {
            const saved = fullscreenState.get(id);
            if (saved) {
              fullscreenState.delete(id);
              item.window.setClientDecorated(saved.clientDecorated);
              item.surface.setDragBlocked(saved.clientDecorated);
              if (saved.maximized) {
                host.maximize(item.window);
              } else {
                item.window.setFrame(saved.frame);
              }
            }
          }
        }
        break;
      case "move":
      case "resize-request":
        if (
          item &&
          lastPress?.id === id &&
          !host.frameState(item.window).maximized &&
          !fullscreenState.has(id)
        ) {
          const startFrame = item.window.frame();
          const startClient = item.surface.clientRect();
          grab = {
            ...lastPress,
            edges: m.w === "resize-request" ? m.edges : 0,
            start: startFrame,
            chromeW: Math.max(0, startFrame.width - startClient.width),
            chromeH: Math.max(0, startFrame.height - startClient.height),
          };
          item.window.activate();
        }
        break;
      case "destroy":
        destroy(id);
        break;
      case "configure":
        // A configure is a proposal. The subsequent commit gives the size the
        // client actually drew, including any client-side shadow margins.
        break;
      case "title":
        if (item) {
          item.window.setTitle(m.title);
          if (!anchors.has(id)) host.setTaskButtonHidden(item.window, !m.title);
        }
        break;
      case "frame": {
        const old = item?.surface.backingSize();
        const changed = old && (old.width !== m.width || old.height !== m.height);
        if (changed) item?.surface.setBacking(m.width, m.height);
        if (popup) place(popup, m.width, m.height);
        const view = item?.surface ?? popup?.view;
        if (view && !m.rects.length) bind(id, view, m.width, m.height);
        for (const r of m.rects)
          view?.blitPixels({ width: r.w, height: r.h, data: r.data }, r.x, r.y);
        // A shell can refuse an exact body size (e.g. its minimum size exceeds
        // the guest's request). The canvas must still retain all of this damage.
        const sizeRec = sizeRecords.get(id);
        if (item && sizeRec) {
          clearTimeout(sizeRec.shellResizeTimer);
          sizeRec.shellResizeTimer = undefined;
          sizeRec._bufW = m.width;
          sizeRec._bufH = m.height;
          applyWaylandBodySize(sizeRec, m.width, m.height, {
            setBodySize: host.setBodySize,
            isMaximized: (win) => host.frameState(win).maximized || fullscreenState.has(id),
            isResizing: (win) => host.isResizing(win) || (grab?.id === id && Boolean(grab.edges)),
          });
        }
        const anchor = anchors.get(id);
        if (item && anchor && !anchor.placed) {
          anchor.placed = true;
          placeTrayPopup(item, anchor);
        }
        break;
      }
    }
  }
  let pending = Promise.resolve();
  port.onmessage = (event: MessageEvent<WlToPage>) => {
    pending = pending
      .then(() => receive(event.data))
      .catch((err: unknown) => {
        console.warn("[linux] Wayland window", err);
      });
  };
  port.onmessageerror = () => {
    console.warn("[linux] Wayland page port messageerror");
  };
  const stop = () => {
    closed = true;
    cancelFrame?.();
    for (const stopWatching of stopPresentation.values()) stopWatching();
    stopPresentation.clear();
    port.close();
    for (const id of windows.keys()) destroy(id);
    for (const id of popups.keys()) destroy(id);
    attention.clear();
    fullscreenState.clear();
    clientDecoratedState.clear();
    unmappedPositions.clear();
  };
  return Object.assign(stop, {
    expectTrayPopup(x: number, y: number) {
      pendingTray = { x, y, expires: Date.now() + TRAY_POPUP_MS };
    },
  });
}
