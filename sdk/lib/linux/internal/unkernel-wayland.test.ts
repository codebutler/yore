import { expect, test, mock } from "bun:test";
import { attachUnkernelWayland } from "./unkernel-wayland.ts";
import type {
  WaylandWindowHost,
  WaylandPointerSample,
} from "../../../platform/vendors/wayland/contract.ts";
import type { WlToPage } from "../../../platform/vendors/unkernel/wayland-protocol.ts";

test("desktop windows, damaged regions, popup input and active clipboard", async () => {
  const channel = new MessageChannel();
  const posted: unknown[] = [];
  channel.port2.onmessage = (e) => posted.push(e.data);
  const id = "1-2";
  let close!: () => void, settle!: () => void, pointer!: (sample: WaylandPointerSample) => void;
  let active = false;
  const win = {
    setTitle: mock(),
    onActiveChange: mock(),
    onContentResize: mock(),
    onGeometrySettled: (fn: () => void) => {
      settle = fn;
    },
    activate: mock(),
  };
  const surface = {
    onPointer: (fn: typeof pointer) => {
      pointer = fn;
    },
    onKey: mock(),
    clientRect: () => ({ left: 50, top: 60, width: 80, height: 40 }),
    backingSize: () => ({ width: 60, height: 30 }),
    setBacking: mock(),
    blitPixels: mock(),
    focus: mock(),
    dispose: mock(),
    capturePointer: mock(),
  };
  const popup = { place: mock(), dispose: mock(), onPointer: mock(), blitPixels: mock() };
  const host = {
    mountToplevel: mock(() => Promise.resolve({ window: win, surface })),
    mountPopup: () => popup,
    setCloseAction: (_: unknown, fn: () => void) => {
      close = fn;
    },
    close: mock(),
    setBodySize: mock(),
    frameState: () => ({ active }),
    readClipboard: () => Promise.resolve(null),
    writeClipboard: mock(),
  };
  const stop = attachUnkernelWayland(channel.port1, host as unknown as WaylandWindowHost);
  const tick = () => new Promise((r) => setTimeout(r, 5));
  async function send(message: WlToPage) {
    channel.port2.postMessage(message);
    await tick();
  }
  try {
    await send({ w: "open", id, kind: "toplevel" });
    expect(host.mountToplevel).toHaveBeenCalledTimes(1);
    expect(host.mountToplevel).toHaveBeenCalledWith(
      expect.objectContaining({
        app: "linux",
        instanceKey: "debian-" + id,
        hideFromTaskbar: false,
      }),
    );
    await send({ w: "title", id, title: "Terminal" });
    expect(win.setTitle).toHaveBeenCalledWith("Terminal");
    const data = new Uint8ClampedArray(4);
    await send({
      w: "frame",
      id,
      width: 60,
      height: 30,
      rects: [{ x: 2, y: 3, w: 1, h: 1, data }],
    });
    expect(surface.blitPixels).toHaveBeenCalledWith({ width: 1, height: 1, data }, 2, 3);
    close();
    settle();
    await send({ w: "open", id: "1-3", parent: id, kind: "popup", x: 8, y: 9 });
    expect(popup.place).toHaveBeenCalledWith(expect.objectContaining({ left: 58, top: 69 }));
    pointer({ phase: "down", clientX: 54, clientY: 66, pointerId: 1, button: 0 });
    await tick();
    expect(posted).toContainEqual({ w: "close", id });
    expect(posted).toContainEqual({ w: "resize", id, width: 80, height: 40 });
    expect(posted).toContainEqual({ w: "popup-dismiss", id: "1-3" });
    expect(posted).toContainEqual({ w: "pointer", id, x: 3, y: 4.5, kind: "down", buttons: 1 });
    await send({ w: "selection", text: "background" });
    expect(host.writeClipboard).not.toHaveBeenCalled();
    active = true;
    await send({ w: "selection", text: "foreground" });
    expect(host.writeClipboard).toHaveBeenCalledWith("foreground");
    await send({ w: "destroy", id });
    expect(host.close).toHaveBeenCalledWith(win);
  } finally {
    stop();
    channel.port2.close();
  }
});
