import { afterEach, expect, test, mock } from "bun:test";
import { registerCanvasWorkerBinding } from "../../../platform/canvas-worker-bridge.ts";
import { attachUnkernelWayland } from "./unkernel-wayland.ts";
import type {
  WaylandKeySample,
  WaylandWindowHost,
  WaylandPointerSample,
} from "../../../platform/vendors/wayland/contract.ts";
import type { WlToPage, PageToWl } from "../../../platform/vendors/unkernel/wayland-protocol.ts";

const id = "1-2";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
});
function setup() {
  let close = () => {},
    settle = () => {},
    contentResize = (_w: number, _h: number) => {},
    keyEvent = (_e: WaylandKeySample) => {},
    active = false;
  let pointer = (_: WaylandPointerSample) => {},
    activation = (_: boolean) => {};
  const win = {
    setTitle: mock(),
    onActiveChange: (fn: typeof activation) => {
      activation = fn;
    },
    onGeometrySettled: (fn: () => void) => {
      settle = fn;
    },
    onContentResize: (fn: (width: number, height: number) => void) => {
      contentResize = fn;
    },
    activate: mock(),
    frame: () => ({ left: 50, top: 60, width: 80, height: 40 }),
    setFrame: mock(),
    setClientDecorated: mock(),
  };
  let presented = true,
    due = () => {},
    frame = (_time: number) => {};
  const surface = {
    transfer(width: number, height: number, callback: () => void) {
      due = callback;
      const token = { type: "canvas-worker-transfer" as const, width, height, displayPaced: true };
      registerCanvasWorkerBinding(token, {
        surface: {},
        transferables: [],
        presented: () => presented,
      });
      return token;
    },
    committed: mock(),
    onPointer: (fn: typeof pointer) => {
      pointer = fn;
    },
    onKey: (fn: typeof keyEvent) => {
      keyEvent = fn;
    },
    clientRect: () => ({ left: 50, top: 60, width: 80, height: 40 }),
    backingSize: () => ({ width: 60, height: 30 }),
    setBacking: mock(),
    blitPixels: mock(),
    setDragBlocked: mock(),
    focus: mock(),
    dispose: mock(),
    capturePointer: mock(),
    releasePointer: mock(),
  };
  const popup = {
    place: mock(),
    setZ: mock(),
    dispose: mock(),
    onPointer: mock(),
    blitPixels: mock(),
    capturePointer: mock(),
    releasePointer: mock(),
  };
  let presentChange = () => {};
  const presentationFrame = mock((callback: typeof frame) => {
    frame = callback;
    return () => {};
  });
  const host = {
    presentationFrame,
    isPresented: () => presented,
    isFrontmostAt: () => false,
    onPresentationChange: (_: unknown, fn: () => void) => {
      presentChange = fn;
      return () => {};
    },
    mountToplevel: mock(() => Promise.resolve({ window: win, surface })),
    mountPopup: () => popup,
    mountLayer: () => popup,
    setCloseAction: (_: unknown, fn: () => void) => {
      close = fn;
    },
    close: mock(),
    setBodySize: mock(() => true),
    isResizing: () => false,
    workingArea: () => ({ width: 800, height: 600 }),
    frameState: () => ({ active, maximized: false }),
    setTaskButtonHidden: mock(),
    setAttention: mock(),
    readClipboard: () => Promise.resolve(null),
    writeClipboard: mock(),
  };
  const posted: PageToWl[] = [];
  const port = {
    onmessage: (_: { data: WlToPage }) => {},
    postMessage: (msg: PageToWl) => posted.push(msg),
    close: mock(),
  };
  const wayland = attachUnkernelWayland(
    port as unknown as MessagePort,
    host as unknown as WaylandWindowHost,
  );
  cleanup.push(wayland);
  async function send(data: WlToPage) {
    port.onmessage({ data });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return {
    present(value: boolean) {
      presented = value;
      presentChange();
      frame(42);
    },
    presentationFrame,
    due: () => {
      due();
    },
    wayland,
    win,
    surface,
    host,
    popup,
    posted,
    send,
    open: () => send({ w: "open", id, kind: "toplevel", title: "Editor", clientDecorated: true }),
    close: () => {
      close();
    },
    settle: () => {
      settle();
    },
    contentResize: (width: number, height: number) => {
      contentResize(width, height);
    },
    key: (sample: Partial<WaylandKeySample> & Pick<WaylandKeySample, "kind" | "code" | "key">) => {
      keyEvent({
        location: 0,
        repeat: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        ...sample,
      });
    },
    pointer: (phase: WaylandPointerSample["phase"], x = 54, y = 66) => {
      pointer({ phase, clientX: x, clientY: y, pointerId: 1, button: 0 });
    },
    active: (value: boolean) => {
      active = value;
      activation(value);
    },
  };
}
test("open mounts the client's decoration mode and Linux identity", async () => {
  const t = setup();
  await t.open();
  expect(t.host.mountToplevel).toHaveBeenCalledWith({
    app: "linux",
    instanceKey: "debian-" + id,
    title: "Editor",
    clientDecorated: true,
    hideFromTaskbar: false,
  });
});
test("untitled clients have no task button until a title arrives", async () => {
  const t = setup();
  await t.send({ w: "open", id, kind: "toplevel" });
  expect(t.host.mountToplevel).toHaveBeenCalledWith(
    expect.objectContaining({ hideFromTaskbar: true }),
  );
  await t.send({ w: "title", id, title: "Terminal" });
  expect(t.win.setTitle).toHaveBeenCalledWith("Terminal");
  expect(t.host.setTaskButtonHidden).toHaveBeenCalledWith(t.win, false);
});
test("frame blits a damage rect and resizes the mounted window", async () => {
  const t = setup();
  await t.open();
  const data = new Uint8ClampedArray(4);
  await t.send({
    w: "frame",
    id,
    width: 70,
    height: 35,
    rects: [{ x: 2, y: 3, w: 1, h: 1, data }],
  });
  expect(t.surface.blitPixels).toHaveBeenCalledWith({ width: 1, height: 1, data }, 2, 3);
  expect(t.surface.setBacking).toHaveBeenCalledWith(70, 35);
  expect(t.host.setBodySize).toHaveBeenCalledWith(t.win, 70, 35);
});
test("close requests guest shutdown", async () => {
  const t = setup();
  await t.open();
  t.close();
  expect(t.posted).toContainEqual({ w: "close", id });
});
test("destroy retires the desktop window", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "destroy", id });
  expect(t.host.close).toHaveBeenCalledWith(t.win);
});
test("pointer is scaled to local coordinates and exits on leave", async () => {
  const t = setup();
  await t.open();
  t.pointer("down");
  t.pointer("leave");
  expect(t.posted).toContainEqual({ w: "pointer", id, x: 3, y: 4.5, kind: "down", buttons: 1 });
  expect(t.posted).toContainEqual({ w: "leave", id });
});
test("settled resize configures the guest", async () => {
  const t = setup();
  await t.open();
  t.settle();
  expect(t.posted).toContainEqual({ w: "resize", id, width: 80, height: 40 });
});
test("popup is positioned relative to its owner and dismisses outside", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "open", kind: "popup", id: "1-3", parent: id, x: 8, y: 9 });
  expect(t.popup.place).toHaveBeenCalledWith(expect.objectContaining({ left: 58, top: 69 }));
  t.pointer("down");
  expect(t.posted).toContainEqual({ w: "popup-dismiss", id: "1-3" });
});
test("guest clipboard requires focus and deactivation clears keyboard focus", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "selection", text: "background" });
  expect(t.host.writeClipboard).not.toHaveBeenCalled();
  t.active(true);
  await t.send({ w: "selection", text: "foreground" });
  expect(t.host.writeClipboard).toHaveBeenCalledWith("foreground");
  t.active(false);
  expect(t.posted).toContainEqual({ w: "blur", id });
});
test("client move follows the captured press", async () => {
  const t = setup();
  await t.open();
  t.pointer("down");
  await t.send({ w: "move", id });
  t.pointer("move", 64, 86);
  expect(t.win.setFrame).toHaveBeenCalledWith({ left: 60, top: 80 });
});

test("visibility follows window events and frame dues go to the worker; nothing runs per frame", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "frame", id, width: 80, height: 40, rects: [] });
  expect(t.posted.find((m) => m.w === "bind")).toMatchObject({ w: "bind", id });
  t.present(true);
  expect(t.posted.at(-1)).toEqual({ w: "visible", ids: [id] });
  const scheduled = t.presentationFrame.mock.calls.length;
  t.due();
  t.due();
  await Promise.resolve();
  expect(t.posted.at(-1)).toEqual({ w: "due", ids: [id] });
  expect(t.posted.filter((m) => m.w === "due")).toHaveLength(1);
  await t.send({ w: "drawn", id });
  expect(t.surface.committed).toHaveBeenCalledTimes(1);
  // No frame callback is requested again until something changes.
  expect(t.presentationFrame.mock.calls.length).toBe(scheduled);
  t.present(false);
  expect(t.posted.at(-1)).toEqual({ w: "visible", ids: [] });
  const count = t.posted.length;
  t.present(false);
  expect(t.posted).toHaveLength(count);
  // A due proves the compositor shows it again.
  t.due();
  await Promise.resolve();
  expect(t.posted.at(-1)).toEqual({ w: "due", ids: [id] });
  t.present(true);
  expect(t.posted.at(-1)).toEqual({ w: "visible", ids: [id] });
});

const menuFrame = (width: number, height: number, frameId = id) =>
  ({ w: "frame", id: frameId, width, height, rects: [] }) satisfies WlToPage;
const openSized = (openId: string, title: string, width: number, height: number) =>
  ({
    w: "open",
    id: openId,
    kind: "toplevel",
    title,
    clientDecorated: false,
    width,
    height,
  }) satisfies WlToPage;
test("after a tray right-click the next menu-sized toplevel is a frameless menu above the click", async () => {
  const t = setup();
  t.wayland.expectTrayPopup(500, 590);
  await t.send(openSized(id, "YAD", 120, 60));
  expect(t.host.mountToplevel).toHaveBeenCalledWith(
    expect.objectContaining({ clientDecorated: true, hideFromTaskbar: true }),
  );
  await t.send(menuFrame(120, 60));
  // The frame is 80x40 (the mock): 12px left of the click, 8px above it.
  expect(t.win.setFrame).toHaveBeenCalledWith({ left: 488, top: 542 });
  // A title never brings back a task button, nor a decoration the frame.
  await t.send({ w: "title", id, title: "Menu" });
  await t.send({ w: "decoration", id, clientDecorated: false });
  expect(t.host.setTaskButtonHidden).not.toHaveBeenCalled();
  expect(t.win.setClientDecorated).not.toHaveBeenCalled();
});
test("an unrelated window that opens before the menu keeps its frame and leaves the hint to the menu", async () => {
  const t = setup();
  t.wayland.expectTrayPopup(500, 590);
  await t.send(openSized(id, "Editor", 900, 700));
  expect(t.host.mountToplevel).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Editor", clientDecorated: false, hideFromTaskbar: false }),
  );
  await t.send(menuFrame(900, 700));
  expect(t.win.setFrame).not.toHaveBeenCalled();
  await t.send(openSized("1-3", "YAD", 120, 60));
  expect(t.host.mountToplevel).toHaveBeenLastCalledWith(
    expect.objectContaining({ clientDecorated: true, hideFromTaskbar: true }),
  );
  await t.send(menuFrame(120, 60, "1-3"));
  expect(t.win.setFrame).toHaveBeenCalledTimes(1);
  // Used once: the next menu-sized window is an ordinary one.
  await t.send(openSized("1-4", "Small", 120, 60));
  expect(t.host.mountToplevel).toHaveBeenLastCalledWith(
    expect.objectContaining({ clientDecorated: false, hideFromTaskbar: false }),
  );
});
test("an expired tray hint is not used", async () => {
  const t = setup();
  const now = Date.now;
  t.wayland.expectTrayPopup(500, 590);
  Date.now = () => now() + 6000;
  try {
    await t.send(openSized(id, "YAD", 120, 60));
  } finally {
    Date.now = now;
  }
  expect(t.host.mountToplevel).toHaveBeenCalledWith(
    expect.objectContaining({ clientDecorated: false }),
  );
});
test("a menu-sized toplevel opened while the pointer is in a tray menu is its submenu, beside it", async () => {
  const t = setup();
  t.wayland.expectTrayPopup(500, 590);
  await t.send(openSized(id, "YAD", 120, 60));
  await t.send(menuFrame(120, 60));
  t.pointer("move", 70, 75);
  await t.send(openSized("1-3", "YAD", 120, 60));
  expect(t.host.mountToplevel).toHaveBeenLastCalledWith(
    expect.objectContaining({ clientDecorated: true, hideFromTaskbar: true }),
  );
  await t.send(menuFrame(120, 60, "1-3"));
  // Beside the parent menu (50..130), 16px above the pointer.
  expect(t.win.setFrame).toHaveBeenLastCalledWith({ left: 130, top: 59 });
});
test("without a tray hint a toplevel keeps its own frame and place", async () => {
  const t = setup();
  await t.send(openSized(id, "YAD", 120, 60));
  await t.send(menuFrame(120, 60));
  expect(t.host.mountToplevel).toHaveBeenCalledWith(
    expect.objectContaining({ clientDecorated: false }),
  );
  expect(t.win.setFrame).not.toHaveBeenCalled();
});

test("programmatic resize configures the guest and a fixed-size guest snaps the body back", async () => {
  const t = setup();
  await t.open();
  await t.send(menuFrame(1280, 846));
  expect(t.host.setBodySize).toHaveBeenCalledTimes(1);
  expect(t.host.setBodySize).toHaveBeenLastCalledWith(t.win, 1280, 846);
  // Shell resizes body (e.g. setGeometry or maximize); guest is configured after settle.
  t.contentResize(1024, 740);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(t.posted).toContainEqual({ w: "resize", id, width: 1024, height: 740 });
  // If the guest declines the resize and re-commits its original buffer, body snaps back to 1:1.
  await t.send(menuFrame(1280, 846));
  expect(t.host.setBodySize).toHaveBeenCalledTimes(2);
  expect(t.host.setBodySize).toHaveBeenLastCalledWith(t.win, 1280, 846);
});

test("pre-first-frame placeholder resize does not shrink a newly mapped guest", async () => {
  const t = setup();
  await t.open();
  // Initial mountToplevel placeholder (320x240) fires before the guest's first frame arrives.
  t.contentResize(320, 240);
  await t.send(menuFrame(1024, 768));
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(t.posted.filter((m) => m.w === "resize")).toEqual([]);
});

test("keyboard events forward key alongside code for empty-code synthetic input", async () => {
  const t = setup();
  await t.open();
  t.key({ kind: "down", code: "", key: "A" });
  t.key({ kind: "up", code: "", key: "A" });
  expect(t.posted).toContainEqual({ w: "key", id, code: "", key: "A", down: true });
  expect(t.posted).toContainEqual({ w: "key", id, code: "", key: "A", down: false });
});

test("attention forwards set and withdraw to host.setAttention and clears on focus", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "attention", id, on: true });
  expect(t.host.setAttention).toHaveBeenCalledTimes(1);
  expect(t.host.setAttention).toHaveBeenLastCalledWith(t.win, true);

  // Activating the window clears pending attention once.
  t.active(true);
  expect(t.host.setAttention).toHaveBeenCalledTimes(2);
  expect(t.host.setAttention).toHaveBeenLastCalledWith(t.win, false);

  // Subsequent focus without a new attention request does not re-clear.
  t.active(false);
  t.active(true);
  expect(t.host.setAttention).toHaveBeenCalledTimes(2);

  // Explicit guest withdrawal clears via host.setAttention(..., false).
  t.active(false);
  await t.send({ w: "attention", id, on: true });
  await t.send({ w: "attention", id, on: false });
  expect(t.host.setAttention).toHaveBeenCalledTimes(4);
  expect(t.host.setAttention).toHaveBeenLastCalledWith(t.win, false);
  // Focusing after explicit withdrawal does not emit a duplicate clear.
  t.active(true);
  expect(t.host.setAttention).toHaveBeenCalledTimes(4);
});

test("pointer press, close request, destroy, and stop clear active attention", async () => {
  const t = setup();
  await t.open();
  await t.send({ w: "attention", id, on: true });
  t.pointer("down");
  expect(t.host.setAttention).toHaveBeenCalledWith(t.win, false);

  // Close button clears attention before forwarding close to guest.
  await t.send({ w: "attention", id, on: true });
  const beforeClose = t.host.setAttention.mock.calls.length;
  t.close();
  expect(t.host.setAttention.mock.calls.length).toBe(beforeClose + 1);
  expect(t.host.setAttention).toHaveBeenLastCalledWith(t.win, false);
  expect(t.posted).toContainEqual({ w: "close", id });

  // Guest destroy clears active attention before host.close.
  await t.send({ w: "attention", id, on: true });
  const order: string[] = [];
  t.host.setAttention.mockImplementation((_w: unknown, requested: boolean) => {
    order.push(`attention:${String(requested)}`);
  });
  t.host.close.mockImplementation(() => {
    order.push("close");
  });
  await t.send({ w: "destroy", id });
  expect(order).toEqual(["attention:false", "close"]);
});

test("pre-open attention applies once mounted unless withdrawn or already active", async () => {
  const t = setup();
  await t.send({ w: "attention", id, on: true });
  expect(t.host.setAttention).not.toHaveBeenCalled();
  await t.open();
  expect(t.host.setAttention).toHaveBeenCalledTimes(1);
  expect(t.host.setAttention).toHaveBeenCalledWith(t.win, true);

  // Stop clears remaining open window attention before closing.
  t.wayland();
  expect(t.host.setAttention).toHaveBeenCalledTimes(2);
  expect(t.host.setAttention).toHaveBeenLastCalledWith(t.win, false);

  // Withdrawn before open does not request attention on mount.
  const t2 = setup();
  await t2.send({ w: "attention", id, on: true });
  await t2.send({ w: "attention", id, on: false });
  await t2.open();
  expect(t2.host.setAttention).not.toHaveBeenCalled();

  // Destroyed before open drops stale attention so a later window does not inherit it.
  const t3 = setup();
  await t3.send({ w: "attention", id, on: true });
  await t3.send({ w: "destroy", id });
  await t3.open();
  expect(t3.host.setAttention).not.toHaveBeenCalled();

  // Already active on mount does not pulse.
  const t4 = setup();
  t4.active(true);
  await t4.send({ w: "attention", id, on: true });
  await t4.open();
  expect(t4.host.setAttention).not.toHaveBeenCalled();
});

test("tray popup menus ignore attention and focus-request activates only the target window", async () => {
  const t = setup();
  t.wayland.expectTrayPopup(500, 590);
  await t.send(openSized(id, "YAD", 120, 60));
  await t.send({ w: "attention", id, on: true });
  expect(t.host.setAttention).not.toHaveBeenCalled();

  await t.send({ w: "focus-request", id: "9-9" });
  expect(t.win.activate).not.toHaveBeenCalled();
  await t.send({ w: "focus-request", id });
  expect(t.win.activate).toHaveBeenCalledTimes(1);
});

test("attention targets only the named window when multiple windows are open", async () => {
  const byId = new Map<
    string,
    { win: ReturnType<typeof setup>["win"]; activate: (v: boolean) => void; active: boolean }
  >();
  const setAttention = mock();
  const host = {
    presentationFrame: () => () => {},
    isPresented: () => true,
    isFrontmostAt: () => false,
    onPresentationChange: () => () => {},
    mountToplevel: mock((opts: { instanceKey: string }) => {
      const key = opts.instanceKey.replace(/^debian-/, "");
      let onActive = (_: boolean) => {};
      const entry = {
        active: false,
        activate: (v: boolean) => {
          entry.active = v;
          onActive(v);
        },
        win: {
          setTitle: mock(),
          onActiveChange: (fn: (v: boolean) => void) => {
            onActive = fn;
          },
          onGeometrySettled: mock(),
          onContentResize: mock(),
          activate: mock(),
          frame: () => ({ left: 0, top: 0, width: 100, height: 100 }),
          setFrame: mock(),
          setClientDecorated: mock(),
          setContentSizeLimits: mock(),
          setInputMargins: mock(),
          setPacer: mock(),
        },
      };
      byId.set(key, entry);
      const surface = {
        transfer: mock(),
        committed: mock(),
        onPointer: mock(),
        onKey: mock(),
        clientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        backingSize: () => ({ width: 100, height: 100 }),
        setBacking: mock(),
        blitPixels: mock(),
        setDragBlocked: mock(),
        focus: mock(),
        dispose: mock(),
        capturePointer: mock(),
        releasePointer: mock(),
      };
      return Promise.resolve({ window: entry.win, surface });
    }),
    mountPopup: mock(),
    setCloseAction: mock(),
    close: mock(),
    setBodySize: mock(() => true),
    isResizing: () => false,
    workingArea: () => ({ width: 800, height: 600 }),
    frameState: (w: unknown) => {
      for (const entry of byId.values())
        if (entry.win === w) return { active: entry.active, maximized: false };
      return { active: false, maximized: false };
    },
    setTaskButtonHidden: mock(),
    setAttention,
    readClipboard: () => Promise.resolve(null),
    writeClipboard: mock(),
  };
  const port = {
    onmessage: (_: { data: WlToPage }) => {},
    postMessage: mock(),
    close: mock(),
  };
  const stop = attachUnkernelWayland(
    port as unknown as MessagePort,
    host as unknown as WaylandWindowHost,
  );
  cleanup.push(stop);
  const send = async (data: WlToPage) => {
    port.onmessage({ data });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  await send({ w: "open", id: "1-2", kind: "toplevel", title: "One" });
  await send({ w: "open", id: "1-3", kind: "toplevel", title: "Two" });
  const first = byId.get("1-2");
  const second = byId.get("1-3");
  if (!first || !second) throw new Error("expected both windows");

  await send({ w: "attention", id: "1-2", on: true });
  expect(setAttention).toHaveBeenCalledTimes(1);
  expect(setAttention).toHaveBeenLastCalledWith(first.win, true);

  // Focusing the other window does not clear the first window's attention.
  second.activate(true);
  expect(setAttention).toHaveBeenCalledTimes(1);

  // Focusing the first window clears its attention only.
  first.activate(true);
  expect(setAttention).toHaveBeenCalledTimes(2);
  expect(setAttention).toHaveBeenLastCalledWith(first.win, false);
});

test("occluded surface reported by canvasWorkerPresented is hidden even when host.isPresented is true", async () => {
  const t = setup();
  let compositorVisible = true;
  t.surface.transfer = (width: number, height: number) => {
    const token = { type: "canvas-worker-transfer" as const, width, height, displayPaced: true };
    registerCanvasWorkerBinding(token, {
      surface: {},
      transferables: [],
      presented: () => compositorVisible,
    });
    return token;
  };
  await t.open();
  await t.send({ w: "frame", id, width: 80, height: 40, rects: [] });
  t.present(true);
  expect(t.posted.at(-1)).toEqual({ w: "visible", ids: [id] });
  // Window is still unminimized on host, but compositor reports it occluded.
  compositorVisible = false;
  t.present(true);
  expect(t.posted.at(-1)).toEqual({ w: "visible", ids: [] });
});

test("fullscreen fills workingArea without chrome and restores previous frame on exit", async () => {
  const t = setup();
  await t.send({ w: "open", id, kind: "toplevel", title: "Video", clientDecorated: false });
  await t.send({ w: "fullscreen", id, on: true });
  expect(t.win.setClientDecorated).toHaveBeenLastCalledWith(true);
  expect(t.surface.setDragBlocked).toHaveBeenLastCalledWith(true);
  expect(t.win.setFrame).toHaveBeenLastCalledWith({ left: 0, top: 0, width: 800, height: 600 });
  expect(t.posted).toContainEqual({ w: "resize", id, width: 800, height: 600 });
  // Frames while fullscreen do not shrink the window back via setBodySize.
  await t.send({ w: "frame", id, width: 400, height: 300, rects: [] });
  expect(t.host.setBodySize).not.toHaveBeenCalled();

  await t.send({ w: "fullscreen", id, on: false });
  expect(t.win.setClientDecorated).toHaveBeenLastCalledWith(false);
  expect(t.surface.setDragBlocked).toHaveBeenLastCalledWith(false);
  expect(t.win.setFrame).toHaveBeenLastCalledWith({ left: 50, top: 60, width: 80, height: 40 });
});

test("resize drag subtracts window chrome before configuring guest content size", async () => {
  const t = setup();
  // Frame is 140x110 while client content rect is 120x80 (chrome: 20x30).
  t.win.frame = () => ({ left: 50, top: 60, width: 140, height: 110 });
  t.surface.clientRect = () => ({ left: 60, top: 80, width: 120, height: 80 });
  await t.open();
  t.pointer("down", 190, 170);
  // edges = 10 (right=8 | bottom=2)
  await t.send({ w: "resize-request", id, edges: 10 });
  t.pointer("move", 210, 185);
  expect(t.win.setFrame).toHaveBeenLastCalledWith({ left: 50, top: 60, width: 160, height: 125 });
  expect(t.posted).toContainEqual({ w: "resize", id, width: 140, height: 95 });
});

test("unmapped-then-remapped window restores its previous position", async () => {
  const t = setup();
  t.win.frame = () => ({ left: 210, top: 140, width: 80, height: 40 });
  await t.open();
  await t.send({ w: "destroy", id });
  await t.send({ w: "open", id, kind: "toplevel", title: "Editor", remap: true });
  expect(t.win.setFrame).toHaveBeenLastCalledWith({ left: 210, top: 140 });
});

test("orphan popups are ignored, popups clamp to workingArea, and clicking a popup does not focus it", async () => {
  const t = setup();
  let popupPointer = (_: WaylandPointerSample) => {};
  t.popup.onPointer = mock((fn: typeof popupPointer) => {
    popupPointer = fn;
  });
  await t.send({ w: "open", kind: "popup", id: "1-9", parent: "9-9", x: 5, y: 5 });
  expect(t.popup.place).not.toHaveBeenCalled();

  await t.open();
  await t.send({ w: "open", kind: "popup", id: "1-3", parent: id, x: 900, y: 700 });
  expect(t.popup.place).toHaveBeenLastCalledWith({ left: 799, top: 599, width: 1, height: 1 });
  t.posted.length = 0;
  popupPointer({ phase: "down", clientX: 799, clientY: 599, pointerId: 1, button: 0 });
  expect(t.posted.filter((m) => m.w === "focus")).toEqual([]);
});

test("fractional geometry settled rounds to integer pixels to prevent 1px resize noise", async () => {
  const t = setup();
  t.surface.clientRect = () => ({ left: 50.4, top: 60.6, width: 60.2, height: 29.8 });
  t.surface.backingSize = () => ({ width: 60, height: 30 });
  await t.open();
  t.posted.length = 0;
  t.settle();
  expect(t.posted).toEqual([{ w: "position", id, x: 50, y: 61 }]);
});

const TEST_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const TEST_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("multi-MIME guest selections (PNG/JPEG/HTML) require focus and reject invalid payloads", async () => {
  const t = setup();
  const writeClipboardData = mock(() => Promise.resolve());
  const readClipboardData = mock(() =>
    Promise.resolve({
      text: "host text",
      html: "<b>host</b>",
      mimes: { "image/png": TEST_PNG },
    }),
  );
  Object.assign(t.host, { writeClipboardData, readClipboardData });
  await t.open();

  // Unfocused guest cannot write image or HTML to the host clipboard.
  await t.send({ w: "selection", html: "<b>bg</b>", mimes: { "image/png": TEST_PNG } });
  expect(writeClipboardData).not.toHaveBeenCalled();

  // Activating the window syncs host multi-MIME clipboard to the guest.
  t.active(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(t.posted).toContainEqual({
    w: "selection",
    text: "host text",
    html: "<b>host</b>",
    mimes: { "image/png": TEST_PNG },
  });

  // Focused guest PNG + HTML + text reaches writeClipboardData.
  await t.send({
    w: "selection",
    text: "guest",
    html: "<i>guest</i>",
    mimes: { "image/jpeg": TEST_JPEG },
  });
  expect(writeClipboardData).toHaveBeenCalledWith({
    text: "guest",
    html: "<i>guest</i>",
    mimes: { "image/jpeg": TEST_JPEG },
  });

  // Invalid PNG payload without valid fallback is dropped cleanly.
  writeClipboardData.mockClear();
  await t.send({ w: "selection", mimes: { "image/png": new Uint8Array([1, 2, 3]) } });
  expect(writeClipboardData).not.toHaveBeenCalled();
});

test("host clipboard read that resolves after window blur is not delivered to guest", async () => {
  const t = setup();
  let resolveClipboard!: (value: { mimes: Record<string, Uint8Array> } | null) => void;
  Object.assign(t.host, {
    readClipboardData: () =>
      new Promise((resolve) => {
        resolveClipboard = resolve;
      }),
  });
  await t.open();
  t.active(true);
  t.active(false);
  resolveClipboard({ mimes: { "image/png": TEST_PNG } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(t.posted.filter((m) => m.w === "selection")).toEqual([]);
});

test("data-control selections mirror to desktop clipboard only when a Linux window or Linux session is active", async () => {
  const t = setup();
  let linuxSessionActive = false;
  const writeClipboardData = mock(() => Promise.resolve());
  Object.assign(t.host, {
    writeClipboardData,
    isLinuxSessionActive: () => linuxSessionActive,
  });

  // 1. No Wayland window mapped and no Linux/Terminal session active:
  //    background guest wl-copy (text or image) must NOT overwrite desktop clipboard.
  await t.send({
    w: "selection",
    text: "background-secret",
    mimes: { "image/png": TEST_PNG },
    dataControl: true,
  });
  expect(writeClipboardData).not.toHaveBeenCalled();

  // 2. No Wayland window mapped, but Terminal Linux session IS active:
  //    wl-copy over data-control (both text and non-text) mirrors to desktop clipboard.
  linuxSessionActive = true;
  await t.send({
    w: "selection",
    text: "from-terminal",
    mimes: { "image/png": TEST_PNG },
    dataControl: true,
  });
  expect(writeClipboardData).toHaveBeenCalledTimes(1);
  expect(writeClipboardData).toHaveBeenLastCalledWith({
    text: "from-terminal",
    mimes: { "image/png": TEST_PNG },
  });

  // 3. Regular (non-data-control) selection with no active Wayland window is still
  //    blocked even when isLinuxSessionActive is true.
  writeClipboardData.mockClear();
  await t.send({ w: "selection", text: "seat-without-window" });
  expect(writeClipboardData).not.toHaveBeenCalled();

  // 4. Active Wayland GUI window allows data-control writes even if isLinuxSessionActive is false.
  linuxSessionActive = false;
  await t.open();
  t.active(true);
  await t.send({
    w: "selection",
    text: "from-gui-wl-copy",
    mimes: { "image/jpeg": TEST_JPEG },
    dataControl: true,
  });
  expect(writeClipboardData).toHaveBeenCalledTimes(1);
  expect(writeClipboardData).toHaveBeenLastCalledWith({
    text: "from-gui-wl-copy",
    mimes: { "image/jpeg": TEST_JPEG },
  });

  // 5. Once the Wayland window blurs (and no Terminal session is active), data-control writes stop mirroring.
  writeClipboardData.mockClear();
  t.active(false);
  await t.send({ w: "selection", text: "after-blur", dataControl: true });
  expect(writeClipboardData).not.toHaveBeenCalled();
});
