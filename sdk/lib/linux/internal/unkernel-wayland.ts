import { waylandWindowHost } from "./wayland-window-host.ts";
import type {
  WaylandMountedWindow,
  WaylandPopupView,
  WaylandSurfaceView,
  WaylandRect,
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

export function attachUnkernelWayland(
  port: MessagePort,
  host: WaylandWindowHost = waylandWindowHost,
): () => void {
  const windows = new Map<string, WaylandMountedWindow>();
  const dismissing = new Set<string>();
  const popups = new Map<string, Popup>();
  let hovered = "",
    closed = false;
  const isClosed = () => closed;
  const send = (msg: PageToWl) => {
    if (!closed) port.postMessage(msg);
  };
  function dismiss(except?: string) {
    for (const id of Array.from(popups.keys()).reverse()) {
      if (id === except) break;
      if (!dismissing.has(id)) {
        dismissing.add(id);
        send({ w: "popup-dismiss", id });
      }
    }
  }
  function destroy(id: string) {
    for (const [child, p] of popups) if (p.parent === id) destroy(child);
    popups.get(id)?.view.dispose();
    popups.delete(id);
    dismissing.delete(id);
    const item = windows.get(id);
    if (item) {
      windows.delete(id);
      host.setCloseAction(item.window, null);
      item.surface.dispose();
      host.close(item.window);
    }
  }
  function place(p: Popup, width = p.rect.width, height = p.rect.height) {
    const parent = windows.get(p.parent)?.surface.clientRect() ?? popups.get(p.parent)?.rect;
    if (parent) {
      p.rect = { left: parent.left + p.x, top: parent.top + p.y, width, height };
      p.view.place(p.rect);
    }
  }
  function input(id: string, view: WaylandSurfaceView | WaylandPopupView, rect: () => WaylandRect) {
    let buttons = 0;
    view.onPointer((e) => {
      const r = rect();
      const backing = windows.get(id)?.surface.backingSize() ?? r;
      const x = ((e.clientX - r.left) * backing.width) / Math.max(1, r.width);
      const y = ((e.clientY - r.top) * backing.height) / Math.max(1, r.height);
      if (e.phase === "leave") {
        hovered = "";
        return;
      }
      hovered = id;
      const bit = [1, 4, 2, 8, 16][e.button] ?? 0;
      if (e.phase === "down") {
        dismiss(id);
        buttons |= bit;
        view.capturePointer(e.pointerId);
        windows.get(id)?.surface.focus();
        send({ w: "focus", id });
      }
      if (e.phase === "up" || e.phase === "cancel") {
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
      send({ w: "pointer", id, x: x - r.left, y: y - r.top, buttons, kind: "wheel", dx, dy });
    });
  }
  async function receive(m: WlToPage) {
    if (closed) return;
    if (m.w === "selection") {
      if (Array.from(windows.values()).some((v) => host.frameState(v.window).active))
        await host.writeClipboard(m.text);
      return;
    }
    if (m.w === "cursor") {
      (windows.get(hovered)?.surface ?? popups.get(hovered)?.view)?.setCursor(m);
      return;
    }
    const id = m.id;
    if (m.w === "open") {
      if (m.kind === "popup") {
        if (!m.parent) return;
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
        const item = await host.mountToplevel({
          app: "linux",
          instanceKey: "debian-" + id,
          title: "Linux",
          clientDecorated: false,
          hideFromTaskbar: false,
        });
        const { window: frame, surface } = item;
        if (isClosed()) {
          surface.dispose();
          host.close(frame);
          return;
        }
        windows.set(id, item);
        input(id, surface, surface.clientRect);
        host.setCloseAction(frame, () => {
          send({ w: "close", id });
        });
        const focus = () => {
          surface.focus();
          send({ w: "focus", id });
          void host
            .readClipboard()
            .then((text) => {
              if (text !== null && windows.has(id) && host.frameState(frame).active)
                send({ w: "selection", text });
            })
            .catch(() => {});
        };
        frame.onActiveChange((active) => {
          if (active) focus();
          else dismiss();
        });
        if (host.frameState(frame).active) focus();
        surface.onKey((e) => {
          send({ w: "key", id, code: e.code, down: e.kind === "down" });
        });
        frame.onGeometrySettled(() => {
          const { width, height } = surface.clientRect();
          const backing = surface.backingSize();
          if (width > 0 && height > 0 && (width !== backing.width || height !== backing.height))
            send({ w: "resize", id, width, height });
          for (const p of popups.values()) place(p);
        });
      }
      return;
    }
    const item = windows.get(id),
      popup = popups.get(id);
    switch (m.w) {
      case "destroy":
        destroy(id);
        break;
      case "configure":
        // A configure is a proposal. The subsequent commit gives the size the
        // client actually drew, including any client-side shadow margins.
        break;
      case "title":
        item?.window.setTitle(m.title);
        break;
      case "frame": {
        const old = item?.surface.backingSize();
        const changed = old && (old.width !== m.width || old.height !== m.height);
        if (changed) item?.surface.setBacking(m.width, m.height);
        if (popup) place(popup, m.width, m.height);
        const view = item?.surface ?? popup?.view;
        for (const r of m.rects)
          view?.blitPixels({ width: r.w, height: r.h, data: r.data }, r.x, r.y);
        // A shell can refuse an exact body size (e.g. its minimum size exceeds
        // the guest's request). The canvas must still retain all of this damage.
        if (changed && item && !host.isResizing(item.window))
          host.setBodySize(item.window, m.width, m.height);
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
  return () => {
    closed = true;
    port.close();
    for (const id of windows.keys()) destroy(id);
    for (const id of popups.keys()) destroy(id);
  };
}
