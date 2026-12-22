import { expect, test } from "bun:test";
import type {
  WaylandMountedWindow,
  WaylandPointerSample,
  WaylandPopupView,
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../sdk/platform/vendors/wayland/contract.ts";
import type {
  WaylandServer,
  WaylandServerEvent,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import { createLinuxClients } from "./clients.ts";

/** A part of `T` a test needs; anything else read from it throws. */
function partial<T extends object>(name: string, given: Partial<T>): T {
  return new Proxy(given as T, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key) as unknown;
      throw new Error(`the test has no ${name}.${String(key)}`);
    },
  });
}

/** A desktop whose windows are made only when the test says so, as the real
 *  one makes them some time after a program's first picture. */
function rig() {
  const queue: WaylandServerEvent[] = [];
  const calls: string[] = [];
  /** What programs were told their windows are. */
  const told: string[] = [];
  const making: (() => void)[] = [];
  let active: WaylandWindow | null = null;
  const names = new Map<WaylandWindow, string>();
  const maximized = new Set<WaylandWindow>();
  /** The windows the desktop resizes by hand, or on their way to a size. */
  const resizing = new Set<string>();
  const morphing = new Set<string>();
  /** Each window's body, and who hears of it. */
  const bodies = new Map<
    string,
    {
      frame: { left: number; top: number; width: number; height: number };
      resized: (width: number, height: number) => void;
      settled: () => void;
    }
  >();
  const pointers = new Map<string, (sample: WaylandPointerSample) => void>();
  const nothing = () => {};
  /** How each window shows its picture. */
  const held = new Map<string, string>();
  /** The sizes programs' pictures gave their windows. */
  const framed: string[] = [];

  function makeWindow(key: string): WaylandMountedWindow {
    const body = {
      frame: { left: 0, top: 0, width: 100, height: 100 },
      resized: (_width: number, _height: number) => {},
      settled: () => {},
    };
    bodies.set(key, body);
    let picture: { width: number; height: number } | null = null;
    const heard: ((active: boolean) => void)[] = [];
    let listening: ((active: boolean) => void) | null = null;
    const window = partial<WaylandWindow>("window", {
      activate() {
        if (active === window) return;
        active = window;
        calls.push(`active ${key}`);
        for (const listener of heard) listener(true);
      },
      setTitle: nothing,
      setClientDecorated: nothing,
      setBacked: nothing,
      frame: () => body.frame,
      setFrame: nothing,
      setContentSizeLimits: nothing,
      setInputMargins: ({ left, top, right, bottom }) =>
        calls.push(`reach ${key} ${[left, top, right, bottom].join()}`),
      onActiveChange(listener) {
        listening = listener;
        heard.push(listening);
      },
      onGeometrySettled: (fn) => void (body.settled = fn),
      onContentResize: (fn) => void (body.resized = fn),
    });
    names.set(window, key);
    const surface = partial<WaylandSurfaceView>("surface", {
      setDragBlocked: nothing,
      // The picture's own place, which is not the window's while it is held.
      clientRect: () => (picture ? { ...body.frame, ...picture } : body.frame),
      hold: (next) => {
        picture = next && { width: next.width, height: next.height };
        held.set(
          key,
          next ? `${String(next.width)}x${String(next.height)} ${next.end} ${next.side}` : "fills",
        );
      },
      onPointer: (handler) => pointers.set(key, handler),
      capturePointer: nothing,
      releasePointer: nothing,
      setCursor: nothing,
      onWheel: nothing,
      onKey: nothing,
      focus: nothing,
      setBacking: nothing,
    });
    return { window, surface };
  }
  const name = (window: WaylandWindow) => names.get(window) ?? "?";

  const clients = createLinuxClients({
    server: partial<WaylandServer>("server", {
      dispatch: () => 0,
      events: () => queue.splice(0),
      activate: (id) => calls.push(`keyboard ${String(id)}`),
      state: (id, now) => told.push(`${String(id)} ${now.maximized ? "maximized" : "plain"}`),
      resize: (id, { width, height }, now) =>
        calls.push(`size ${String(id)} ${String(width)}x${String(height)}${now ? " so far" : ""}`),
      motion: (id, x, y) => calls.push(`over ${String(id)} ${String(x)},${String(y)}`),
      leave: () => calls.push("over nothing"),
      button: (button, up) => calls.push(`button ${String(button)} ${up ? "up" : "down"}`),
      dropHere: () => calls.push("asked for the files"),
      dragFiles: (list) => calls.push(`offered ${list.trim()}`),
    }),
    surfaces: { claim: nothing, drawn: nothing },
    host: partial<WaylandWindowHost>("host", {
      mountLayer: ({ input }) => {
        calls.push(`layer${input ? "" : " without input"}`);
        return partial<WaylandPopupView>("layer", {
          place: ({ left, top, width, height }) =>
            calls.push(`at ${String(left)},${String(top)} ${String(width)}x${String(height)}`),
          setBacking: nothing,
          onPointer: nothing,
          onWheel: nothing,
          dispose: () => calls.push("layer gone"),
        });
      },
      mountToplevel: ({ instanceKey, sheet }) =>
        new Promise((resolve) => {
          if (sheet)
            calls.push(
              `${instanceKey} is a sheet on ${name(sheet.on)} under ${String(sheet.titlebar)}`,
            );
          making.push(() => {
            resolve(makeWindow(instanceKey));
          });
        }),
      isPresented: () => true,
      isFrontmostAt: (_window, x, y) => x < 100 && y < 120,
      isResizing: (window) => resizing.has(name(window)),
      isMorphing: (window) => morphing.has(name(window)),
      onPresentationChange: () => nothing,
      setCloseAction: nothing,
      setTaskButtonHidden: nothing,
      setCoversScreen: nothing,
      setOwner: (window, owner) =>
        calls.push(`${name(window)} belongs to ${owner ? name(owner) : "none"}`),
      takesSheet: () => true,
      close: (window) => calls.push(`close ${name(window)}`),
      joinGroup: (window, place) => calls.push(`group ${name(window)} ${place.group}`),
      beginDrag: (window, pointerId, x, y) =>
        calls.push(`drag ${name(window)} ${String(pointerId)} ${String(x)},${String(y)}`),
      setBodySize(window, width, height) {
        const own = bodies.get(name(window));
        framed.push(`${String(width)}x${String(height)}`);
        if (own) own.frame = { ...own.frame, width, height };
        own?.resized(width, height);
        return true;
      },
      frameState: (window) => ({ active: active === window, maximized: maximized.has(window) }),
      workingArea: () => ({ width: 1000, height: 700 }),
      maximize(window) {
        maximized.add(window);
        calls.push(`maximize ${name(window)}`);
      },
      minimize: (window) => calls.push(`minimize ${name(window)}`),
    }),
    display: () => ({ width: 1000, height: 700 }),
    screen: () => ({ left: 0, top: 0, width: 1000, height: 700 }),
    free: () => ({ left: 0, top: 0, width: 1000, height: 670 }),
    bare: () => active === null,
    covers: (on) => calls.push(on ? "covers the taskbar" : "shows the taskbar"),
    reserve(edge, size) {
      calls.push(`keep ${edge} ${String(size)}`);
      return nothing;
    },
    identify: () => ({ app: "program", label: "Program" }),
    dropped: (paths, at, own) =>
      calls.push(`dropped ${paths.join()} ${String(at.x)},${String(at.y)} ${own ? "own" : "copy"}`),
  });

  const say = (...events: WaylandServerEvent[]) => {
    queue.push(...events);
    clients.pump();
  };
  const appear = (id: number, pid = 1) => {
    say(
      { type: "created", id, client: pid, pid },
      { type: "decoration", id, client: true },
      {
        type: "content",
        id,
        parent: 0,
        dx: 0,
        dy: 0,
        width: 100,
        height: 100,
        geometry: { x: 0, y: 0, width: 100, height: 100 },
        buffer: { width: 100, height: 100 },
      },
    );
  };
  /** The windows asked for are made now. */
  const make = async () => {
    for (const ready of making.splice(0)) ready();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const draw = (id: number, width: number, height: number) => {
    say({
      type: "content",
      id,
      parent: 0,
      dx: 0,
      dy: 0,
      width,
      height,
      geometry: { x: 0, y: 0, width, height },
      buffer: { width, height },
    });
  };
  /** Window `id` of program `pid`, a dialog of window `parent`. */
  const dialog = (id: number, parent: number, modal = true, appId = "computer.yore.Text") => {
    say(
      { type: "created", id, client: 1, pid: 1 },
      { type: "app-id", id, appId },
      { type: "parent", id, parent },
      { type: "modal", id, on: modal },
    );
    draw(id, 50, 50);
  };
  /** The desktop gives window 1 this frame, as one step of a resize. */
  const step = (frame: { left?: number; top?: number; width: number; height: number }) => {
    const body = bodies.get("wayland-1");
    if (!body) throw new Error("window 1 is not here");
    body.frame = { left: 0, top: 0, ...frame };
    body.resized(frame.width, frame.height);
  };
  const settled = () => bodies.get("wayland-1")?.settled();
  return {
    calls,
    told,
    say,
    appear,
    dialog,
    draw,
    make,
    clients,
    pointers,
    resizing,
    morphing,
    held,
    framed,
    step,
    settled,
  };
}

test("a window that asked for the front before it was made comes forward once it is", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  // A program asks right after its first picture; its window is still made.
  say({ type: "focus-requested", id: 1 });
  expect(calls).toEqual([]);
  await make();
  expect(calls).toEqual(["active wayland-1", "keyboard 1"]);
});

test("what a program asked of its window meanwhile is done in the order it asked", async () => {
  const { calls, told, say, appear, make } = rig();
  appear(1);
  say({ type: "maximize", id: 1, on: true }, { type: "minimize", id: 1 });
  await make();
  expect(calls).toEqual(["maximize wayland-1", "size 1 1000x700", "minimize wayland-1"]);
  // Never first that it is not what it asked to be.
  expect(told[0]).toBe("1 maximized");
});

test("a program's next window has the keyboard when its last one had it", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  await make();
  appear(2);
  await make();
  // The user is in another program.
  expect(calls.filter((call) => call.startsWith("keyboard"))).toEqual([]);
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  appear(3);
  await make();
  expect(calls).toContain("keyboard 3");
});

test("a dialog has the keyboard when its window had it, and only then", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  await make();
  const dialog = async (id: number) => {
    say({ type: "created", id, client: 1, pid: 1 }, { type: "parent", id, parent: 1 });
    say({
      type: "content",
      id,
      parent: 0,
      dx: 0,
      dy: 0,
      width: 50,
      height: 50,
      geometry: { x: 0, y: 0, width: 50, height: 50 },
      buffer: { width: 50, height: 50 },
    });
    await make();
  };
  // The user is in another program: its dialog takes nothing from them.
  await dialog(2);
  expect(calls).toEqual(["wayland-2 belongs to wayland-1"]);
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  await dialog(3);
  expect(calls).toEqual(["wayland-3 belongs to wayland-1", "active wayland-3", "keyboard 3"]);
  // Its window gone, a dialog its program keeps stays.
  calls.length = 0;
  say({ type: "destroyed", id: 1 });
  expect(calls).toEqual([
    "wayland-2 belongs to none",
    "wayland-3 belongs to none",
    "close wayland-1",
  ]);
});

test("a Yore app's sheet hangs from its window, which has the keyboard back when it goes", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  dialog(2, 1);
  expect(calls).toEqual(["wayland-2 is a sheet on wayland-1 under 20"]);
  await make();
  expect(calls.at(-1)).toBe("keyboard 2");
  calls.length = 0;
  say({ type: "destroyed", id: 2 });
  expect(calls).toEqual(["close wayland-2", "active wayland-1", "keyboard 1"]);
});

test("a sheet that goes behind another program's window takes no keyboard", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1);
  await make();
  appear(3);
  await make();
  say({ type: "focus-requested", id: 3 });
  await make();
  calls.length = 0;
  say({ type: "destroyed", id: 2 });
  expect(calls).toEqual(["close wayland-2"]);
});

test("a Yore app's window that is no sheet, and another program's modal dialog, are windows", async () => {
  const { calls, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1, false);
  dialog(3, 1, true, "org.gimp.GIMP");
  await make();
  expect(calls).toEqual(["wayland-2 belongs to wayland-1", "wayland-3 belongs to wayland-1"]);
});

test("a window that waits for its modal dialog hands it the keyboard", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1, true, "org.gimp.GIMP");
  await make();
  calls.length = 0;
  say({ type: "focus-requested", id: 1 });
  await make();
  expect(calls.slice(-2)).toEqual(["active wayland-2", "keyboard 2"]);
  // Gone, or no longer modal: the window has it.
  say({ type: "modal", id: 2, on: false });
  say({ type: "focus-requested", id: 1 });
  await make();
  expect(calls.at(-1)).toBe("keyboard 1");
});

test("a second sheet of a window hangs from the first", async () => {
  const { calls, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1);
  await make();
  calls.length = 0;
  dialog(3, 1);
  expect(calls).toEqual(["wayland-3 is a sheet on wayland-2 under 0"]);
});

test("a sheet its program keeps when the window goes is a window of its own", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1);
  await make();
  calls.length = 0;
  say({ type: "destroyed", id: 1 });
  expect(calls).toEqual(["close wayland-2", "close wayland-1"]);
  await make();
  expect(calls.filter((call) => call.includes("sheet"))).toEqual([]);
  say({ type: "focus-requested", id: 2 });
  expect(calls.at(-1)).toBe("keyboard 2");
});

test("a sheet is not moved, maximized or put away apart from its window", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  dialog(2, 1);
  await make();
  calls.length = 0;
  say(
    { type: "maximize", id: 2, on: true },
    { type: "fullscreen", id: 2, on: true },
    { type: "minimize", id: 2 },
  );
  expect(calls).toEqual([]);
});

test("a program's files are asked for before the drop is told, and land where they were let go", async () => {
  const { calls, say, appear, make, clients } = rig();
  appear(1);
  await make();
  say({ type: "drag-started", files: true });
  clients.moved({ x: 10, y: 10 });
  clients.moved({ x: 300, y: 10 });
  clients.release({ x: 300, y: 10 }, () => calls.push("routed"));
  say({ type: "drag-ended", taken: false });
  say({
    type: "dropped",
    list: "# a comment\r\nfile:///a%20b\r\nhttps://x.example/\r\n",
    own: false,
  });
  expect(calls).toEqual([
    "over 1 10,10",
    "over nothing",
    "routed",
    "asked for the files",
    "dropped /a b 300,10 copy",
  ]);
});

test("a drop nothing came of does not keep the next drag from ending", async () => {
  const { calls, say, appear, make, clients } = rig();
  appear(1);
  await make();
  for (const answered of [true, false]) {
    say({ type: "drag-started", files: true });
    clients.release({ x: 300, y: 10 }, () => undefined);
    say({ type: "drag-ended", taken: false });
    if (answered) say({ type: "dropped", list: "", own: false });
  }
  calls.length = 0;
  say({ type: "drag-started", files: false });
  clients.moved({ x: 10, y: 10 });
  clients.release({ x: 10, y: 10 }, () => undefined);
  expect(calls).toEqual(["over 1 10,10", "button 0 up"]);
});

test("files of the desktop's own go to the program under the pointer, or back to the desktop", async () => {
  const { calls, appear, make, clients, say } = rig();
  appear(1);
  await make();
  expect(clients.covers(10, 10)).toBe(true);
  expect(clients.covers(300, 10)).toBe(false);
  // The window's own frame is not the program's.
  expect(clients.covers(10, 110)).toBe(false);
  expect(clients.dragFiles(["/a b"])).toBe(true);
  clients.moved({ x: 10, y: 10 });
  clients.release({ x: 10, y: 10 }, () => undefined);
  say({ type: "drag-ended", taken: true });
  expect(calls).toEqual(["offered file:///a%20b", "over 1 10,10", "button 0 up"]);
  calls.length = 0;
  clients.dragFiles(["/a"]);
  clients.release({ x: 300, y: 10 }, () => undefined);
  expect(calls).toEqual(["offered file:///a", "dropped /a 300,10 own", "button 0 up"]);
});

test("a program asked for on a window's behalf opens over it, while it is asked", async () => {
  const { calls, say, appear, make, clients } = rig();
  appear(1);
  await make();
  // There is no such window to open over.
  clients.openOver(7, "program")();
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  const release = clients.openOver(1, "program");
  appear(2, 2);
  await make();
  expect(calls).toEqual(["wayland-2 belongs to wayland-1", "active wayland-2", "keyboard 2"]);
  release();
  calls.length = 0;
  appear(3, 3);
  await make();
  expect(calls).toEqual([]);
});

test("Yore's own wallpaper is no window: it shows once it fills the display, and hears no pointer", () => {
  const { calls, say, draw, clients } = rig();
  const release = clients.showAs(9, "wallpaper");
  say({ type: "created", id: 1, client: 1, pid: 9 });
  draw(1, 960, 600);
  expect(calls).toEqual(["size 1 1000x700"]);
  calls.length = 0;
  draw(1, 1000, 700);
  // The bare desktop's keys are the wallpaper's.
  expect(calls).toEqual(["layer without input", "at 0,0 1000x700", "keyboard 1"]);
  calls.length = 0;
  say({ type: "destroyed", id: 1 });
  expect(calls).toEqual(["layer gone"]);
  release();
});

test("a launcher has the keyboard while it is up, and gives it back to the window", async () => {
  const { calls, say, appear, draw, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  say({
    type: "layer",
    id: 2,
    pid: 3,
    level: "overlay",
    edges: { top: false, bottom: false, left: false, right: false },
    zone: 0,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    keys: "always",
    size: { width: 200, height: 100 },
  });
  draw(2, 200, 100);
  expect(calls).toEqual(["size 2 200x100", "layer", "at 400,285 200x100", "keyboard 2"]);
  calls.length = 0;
  say({ type: "destroyed", id: 2 });
  expect(calls).toEqual(["layer gone", "keyboard 1"]);
});

test("the screen stays on only for a window that shows", async () => {
  const { say, appear, make, clients } = rig();
  say({ type: "inhibit", id: 1, on: true });
  expect(clients.keepsAwake()).toBe(false);
  appear(1);
  await make();
  expect(clients.keepsAwake()).toBe(true);
  say({ type: "inhibit", id: 1, on: false });
  expect(clients.keepsAwake()).toBe(false);
});

test("a press a program turns into a move is the desktop's from then on", async () => {
  const { calls, say, appear, make, pointers } = rig();
  appear(1);
  await make();
  const pointer = (phase: "down" | "up", x: number) =>
    pointers.get("wayland-1")?.({ phase, pointerId: 7, button: 0, clientX: x, clientY: 5 });
  pointer("down", 20);
  say({ type: "move", id: 1 });
  // One that comes after the button is up moves nothing.
  pointer("up", 20);
  say({ type: "move", id: 1 });
  expect(calls.filter((call) => /^(button|drag)/.test(call))).toEqual([
    "button 0 down",
    "drag wayland-1 7 20,5",
    "button 0 up",
  ]);
});

test("a program's window joins its group whenever it comes, and again when it comes back", async () => {
  const { calls, say, appear, make, clients } = rig();
  const place = {
    name: "Side",
    group: "g",
    lead: false,
    dockTo: null,
    side: "bottom",
    align: "start",
    fitHeight: false,
    fitWidth: false,
  } as const;
  clients.group(1, "Side", place);
  for (const id of [1, 2]) {
    say({ type: "title", id, title: "Side" });
    appear(id, 1);
    say({ type: "title", id, title: "Side" });
    await make();
    say({ type: "destroyed", id });
  }
  appear(3, 1);
  await make();
  expect(calls.filter((call) => call.startsWith("group"))).toEqual([
    "group wayland-1 program/g",
    "group wayland-2 program/g",
  ]);
});

test("a press on one program's window moves no other's, and its group is its own", async () => {
  const { calls, say, appear, make, clients, pointers } = rig();
  const place = {
    name: "Main",
    group: "g",
    lead: true,
    dockTo: null,
    side: "bottom",
    align: "start",
    fitHeight: false,
    fitWidth: false,
  } as const;
  for (const id of [1, 2]) {
    appear(id, id);
    say({ type: "title", id, title: "Main" });
    clients.group(id, "Main", place);
    await make();
  }
  const [first, second] = calls.filter((call) => call.startsWith("group"));
  expect(first).toBe("group wayland-1 program/g");
  expect(second).toBe("group wayland-2 program/g/2");
  // Nor by a name made to read as that one's.
  appear(3, 3);
  say({ type: "title", id: 3, title: "Main" });
  clients.group(3, "Main", { ...place, group: "g/2" });
  await make();
  expect(calls).toContain("group wayland-3 program/g%2F2");
  pointers.get("wayland-1")?.({ phase: "down", pointerId: 7, button: 0, clientX: 5, clientY: 5 });
  say({ type: "move", id: 2 }, { type: "resize", id: 2, edges: 1 });
  expect(calls.filter((call) => call.startsWith("drag"))).toEqual([]);
  say({ type: "move", id: 1 });
  expect(calls.filter((call) => call.startsWith("drag"))).toEqual(["drag wayland-1 7 5,5"]);
});

test("a full-screen window covers the taskbar while it is the active one", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1 });
  calls.length = 0;
  say({ type: "fullscreen", id: 1, on: true });
  const told = () => calls.splice(0).filter((call) => call.endsWith("the taskbar"));
  expect(told()).toEqual(["covers the taskbar"]);
  appear(2, 2);
  await make();
  say({ type: "focus-requested", id: 2 });
  await make();
  expect(told()).toEqual(["shows the taskbar"]);
  say({ type: "focus-requested", id: 1 });
  expect(told()).toEqual(["covers the taskbar"]);
  say({ type: "destroyed", id: 1 });
  await make();
  expect(told()).toEqual(["shows the taskbar"]);
});

/** Past what the desktop waits for a size, or an answer to one, to hold. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 160));

test("a program hears every size its window passes through on its way to another", async () => {
  const { calls, appear, make, draw, morphing, held, framed, step } = rig();
  appear(1);
  await make();
  calls.length = framed.length = 0;
  morphing.add("wayland-1");
  step({ width: 60, height: 80 });
  step({ width: 40, height: 60 });
  expect(calls).toEqual(["size 1 60x80 so far", "size 1 40x60 so far"]);
  // The picture it had is shown as it is, never stretched.
  expect(held.get("wayland-1")).toBe("100x100 top left");
  // What it draws on the way is not the size it wants.
  draw(1, 60, 80);
  expect(held.get("wayland-1")).toBe("60x80 top left");
  morphing.delete("wayland-1");
  draw(1, 40, 60);
  expect(held.get("wayland-1")).toBe("40x60 top left");
  await quiet();
  expect(calls.at(-1)).toBe("size 1 40x60");
  expect(framed).toEqual([]);
});

test("a program is told a size the desktop gives its window at once", async () => {
  const { calls, appear, make, step, settled } = rig();
  appear(1);
  await make();
  calls.length = 0;
  // Back from the whole screen, or fitted to a smaller one: neither dragged
  // nor animated.
  step({ width: 300, height: 200 });
  settled();
  await quiet();
  expect(calls).toEqual(["size 1 300x200"]);
});

test("a picture that comes late does not take its window back a step", async () => {
  const { calls, appear, make, draw, resizing, held, framed, step, settled } = rig();
  appear(1);
  await make();
  calls.length = framed.length = 0;
  resizing.add("wayland-1");
  step({ width: 150, height: 100 });
  step({ width: 200, height: 100 });
  resizing.delete("wayland-1");
  settled();
  expect(calls).toEqual(["size 1 150x100 so far", "size 1 200x100 so far", "size 1 200x100"]);
  draw(1, 150, 100);
  // However long the program takes for the last one.
  await quiet();
  expect(framed).toEqual([]);
  draw(1, 200, 100);
  await quiet();
  expect(framed.filter((size) => size !== "200x100")).toEqual([]);
  expect(held.get("wayland-1")).toBe("200x100 top left");
  framed.length = 0;
  // From then on its size is its own again.
  draw(1, 90, 90);
  expect(framed).toEqual(["90x90"]);
});

test("a window back from the full screen is not pulled up to its last picture there", async () => {
  const { calls, say, appear, make, draw, framed, step, settled } = rig();
  appear(1);
  await make();
  say({ type: "fullscreen", id: 1, on: true });
  step({ width: 1000, height: 700 });
  settled();
  await quiet();
  draw(1, 1000, 700);
  calls.length = framed.length = 0;
  say({ type: "fullscreen", id: 1, on: false });
  // Drawn before it knew, once before its window's new size is reported and
  // once after.
  draw(1, 1000, 700);
  step({ width: 100, height: 100 });
  draw(1, 1000, 700);
  settled();
  await quiet();
  expect(framed).toEqual([]);
  expect(calls.filter((call) => call.startsWith("size"))).toEqual(["size 1 100x100"]);
  draw(1, 100, 100);
  expect(framed.filter((size) => size !== "100x100")).toEqual([]);
});

test("a window is as large as its program made it for the size it was given", async () => {
  const { appear, make, draw, resizing, framed, step, settled } = rig();
  appear(1);
  await make();
  framed.length = 0;
  resizing.add("wayland-1");
  // A terminal draws whole characters.
  step({ width: 157, height: 103 });
  draw(1, 150, 100);
  resizing.delete("wayland-1");
  settled();
  expect(framed).toEqual([]);
  await quiet();
  expect(framed).toEqual(["150x100"]);
});

test("a window takes the pointer as far into its shadow as its program asks", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  // Said before its window is made, and changed after.
  say({ type: "reach", id: 1, left: 10, top: 10, right: 10, bottom: 10 });
  await make();
  const told = () => calls.splice(0).filter((call) => call.startsWith("reach"));
  expect(told()).toEqual(["reach wayland-1 10,10,10,10"]);
  say({ type: "reach", id: 1, left: 0, top: 0, right: 0, bottom: 0 });
  expect(told()).toEqual(["reach wayland-1 0,0,0,0"]);
});

test("a window resized by its left edge keeps its picture at the right", async () => {
  const { appear, make, resizing, held, step } = rig();
  appear(1);
  await make();
  resizing.add("wayland-1");
  step({ left: -50, width: 150, height: 100 });
  expect(held.get("wayland-1")).toBe("100x100 top right");
  step({ top: -20, width: 100, height: 120 });
  expect(held.get("wayland-1")).toBe("100x100 bottom left");
});
