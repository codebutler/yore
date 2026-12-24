import { expect, spyOn, test } from "bun:test";
import { ARRIVE_MS, LATE_MS, STALL_MS } from "./pace.ts";
import type {
  WindowContentSizeLimits,
  WindowFramePacer,
} from "../../../sdk/platform/renderer/window-frame-contract.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import type {
  WaylandKeySample,
  WaylandMountedWindow,
  WaylandPointerSample,
  WaylandPopupView,
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../sdk/platform/vendors/wayland/contract.ts";
import type {
  LayerRequest,
  WaylandServer,
  WaylandServerEvent,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import { installScreens } from "../../../sdk/platform/screens.ts";
import { createLinuxClients, type KeyStroke } from "./clients.ts";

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
/** The process X11 programs' windows are of. */
const X11 = 600;

/** The one screen there is. */
const WHOLE = { left: 0, top: 0, width: 1000, height: 700 };

function rig(
  free: Parameters<typeof createLinuxClients>[0]["free"] = () => ({
    left: 0,
    top: 0,
    width: 1000,
    height: 670,
  }),
) {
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
  /** The windows that are out of sight. */
  const away = new Set<string>();
  /** What the desktop's own close does to each. */
  const closing = new Map<string, (() => void) | null>();
  /** Each window's body, and who hears of it. */
  const bodies = new Map<
    string,
    {
      frame: { left: number; top: number; width: number; height: number };
      resized: (width: number, height: number) => void;
      settled: () => void;
      pacer: WindowFramePacer | null;
    }
  >();
  const keys = new Map<string, (sample: WaylandKeySample) => boolean>();
  const pointers = new Map<string, (sample: WaylandPointerSample) => void>();
  const nothing = () => {};
  /** How each window shows its picture. */
  const held = new Map<string, string>();
  /** The sizes programs' pictures gave their windows. */
  const framed: string[] = [];
  /** What is said about who has the pointer. */
  const pointing: string[] = [];
  const typed: string[] = [];
  /** A program has a field that takes text. */
  let takesText = true;
  /** The lock screen, or a saver, is over everything. */
  let shut = false;
  /** The windows that do not fit on the screen. */
  const large = new Set<string>();
  /** The app each window is of. */
  const apps = new Map<string, string>();
  /** The sizes each window was known to allow when it was made. */
  const allowed = new Map<string, WindowContentSizeLimits | undefined>();
  /** The programs that were started, and wait for their window. */
  const starts: { id: string; label: string; at: number }[] = [];
  let layerPointer: ((sample: WaylandPointerSample) => void) | null = null;
  /** Says that the desktop showed a wallpaper's or saver's last picture. */
  let layerShown = () => {};
  /** The surfaces that may draw their next picture, and when each was told. */
  const drawing: { id: number; at: number }[] = [];
  /** The windows whose programs think that nobody sees them. */
  const unseen = new Set<number>();
  let pictureMs = 0;

  type Body = NonNullable<ReturnType<(typeof bodies)["get"]>>;
  function place(body: Body, frame: Body["frame"]) {
    const { width, height } = body.frame;
    body.frame = frame;
    if (frame.width !== width || frame.height !== height) body.resized(frame.width, frame.height);
  }

  function makeWindow(key: string): WaylandMountedWindow {
    const body: Body = {
      frame: { left: 0, top: 0, width: 100, height: 100 },
      resized: (_width: number, _height: number) => {},
      settled: () => {},
      pacer: null,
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
      setFrame: (frame) => {
        place(body, { ...body.frame, ...frame });
      },
      setContentSizeLimits: nothing,
      setPacer: (pacer) => void (body.pacer = pacer),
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
    if (large.has(key)) maximized.add(window);
    const surface = partial<WaylandSurfaceView>("surface", {
      setDragBlocked: nothing,
      transfer: nothing,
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
      onKey: (handler) => keys.set(key, handler),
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
      shut: (on) => calls.push(on ? "keyboard nobody's" : "open"),
      state(id, now) {
        told.push(`${String(id)} ${now.maximized ? "maximized" : "plain"}`);
        if (now.suspended) unseen.add(id);
        else unseen.delete(id);
      },
      presented: (id) => drawing.push({ id, at: performance.now() }),
      resize: (id, { width, height }, now) =>
        calls.push(`size ${String(id)} ${String(width)}x${String(height)}${now ? " so far" : ""}`),
      motion: (id, x, y) => calls.push(`over ${String(id)} ${String(x)},${String(y)}`),
      leave: () => calls.push("over nothing"),
      went: (dx, dy) => pointing.push(`went ${String(dx)},${String(dy)}`),
      allowHold: (id) => pointing.push(`${String(id)} may hold`),
      key: (evdev, down, forward, time) => {
        typed.push(
          `${String(evdev)} ${down ? "down" : "up"}${forward ? "" : ", kept"} at ${String(time)}`,
        );
      },
      repeat: (evdev, time) => typed.push(`${String(evdev)} held at ${String(time)}`),
      close: (id) => calls.push(`asked ${String(id)} to close`),
      placePopup: (id, { x, y, width, height }) =>
        calls.push(
          `room for ${String(id)}: ${String(width)}x${String(height)} at ${String(x)},${String(y)}`,
        ),
      button: (button, up) => calls.push(`button ${String(button)} ${up ? "up" : "down"}`),
      dropHere: () => calls.push("asked for the files"),
      x11Speaker: () => X11,
      zone: ({ width, height }) => told.push(`room ${String(width)}x${String(height)}`),
      zoned: (id, { x, y }) => told.push(`${String(id)} is at ${String(x)},${String(y)}`),
      write: (text) => calls.push(`wrote ${text}`) > 0,
      // The Q here is another keyboard's A.
      writeKey: (evdev, text) =>
        takesText && evdev === 16 && text !== "q" && typed.push(`wrote ${text}`) > 0,
      dragFiles: (list) => calls.push(`offered ${list.trim()}`),
    }),
    surfaces: { claim: (_id, claim) => claim(), drawn: nothing },
    host: partial<WaylandWindowHost>("host", {
      mountPopup: () =>
        partial<WaylandPopupView>("popup", {
          transfer: nothing,
          place: ({ left, top }) => calls.push(`popup at ${String(left)},${String(top)}`),
          onPointer: nothing,
          onWheel: nothing,
          setBacking: nothing,
          setCursor: nothing,
          dispose: () => calls.push("popup gone"),
        }),
      mountLayer: ({ input }) => {
        calls.push(`layer${input ? "" : " without input"}`);
        return partial<WaylandPopupView>("layer", {
          transfer: (_width, _height, shown) => void (layerShown = shown),
          place: ({ left, top, width, height }) =>
            calls.push(`at ${String(left)},${String(top)} ${String(width)}x${String(height)}`),
          setZ: (z) => calls.push(`lies at ${String(z)}`),
          setBacking: nothing,
          onPointer: (handler) => void (layerPointer = handler),
          setCursor: nothing,
          capturePointer: nothing,
          onWheel: nothing,
          dispose: () => calls.push("layer gone"),
        });
      },
      mountToplevel: ({ instanceKey, sheet, app, limits }) =>
        new Promise((resolve) => {
          apps.set(instanceKey, app);
          allowed.set(instanceKey, limits);
          if (sheet)
            calls.push(
              `${instanceKey} is a sheet on ${name(sheet.on)} under ${String(sheet.titlebar)}`,
            );
          making.push(() => {
            resolve(makeWindow(instanceKey));
          });
        }),
      isPresented: (window) => !away.has(name(window)),
      rootOf: (window) => Number(name(window).slice("wayland-".length)) as WidgetId,
      setAttention: (window, on) => calls.push(`${name(window)} ${on ? "asks" : "is quiet"}`),
      isFrontmostAt: (_window, x, y) => x < 100 && y < 120,
      isResizing: (window) => resizing.has(name(window)),
      isMorphing: (window) => morphing.has(name(window)),
      onPresentationChange: () => nothing,
      setCloseAction: (window, action) => void closing.set(name(window), action),
      setTaskButtonHidden: (window, hidden) =>
        calls.push(`${name(window)} ${hidden ? "without" : "with"} a button`),
      setCoversScreen: nothing,
      setOwner: (window, owner) =>
        calls.push(`${name(window)} belongs to ${owner ? name(owner) : "none"}`),
      takesSheet: () => true,
      close: (window) => calls.push(`close ${name(window)}`),
      joinGroup(window, place, covered) {
        calls.push(`group ${name(window)} ${place.group}`);
        covered(place.side);
      },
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
    free,
    bare: () => active === null,
    shut: () => shut,
    pictureMs: () => pictureMs,
    holdPointer: (hold) =>
      pointing.push(
        typeof hold === "object" && hold
          ? `in ${[hold.left, hold.top, hold.width, hold.height].join()}`
          : (hold ?? "free"),
      ),
    covers: (on) => calls.push(on ? "covers the taskbar" : "shows the taskbar"),
    overlays: (on) => calls.push(on ? "over the taskbar" : "beside the taskbar"),
    reserve(edge, size) {
      calls.push(`keep ${edge} ${String(size)}`);
      return nothing;
    },
    identify: (appId) =>
      appId.startsWith("Unheard of")
        ? { app: appId, label: appId, unknown: true }
        : { app: appId || "program", label: "Program" },
    starting: (app) => starts.find((each) => app === null || each.id === app) ?? null,
    drop: (at) => {
      calls.push(`let go at ${String(at.x)},${String(at.y)}`);
      return (paths, own) => calls.push(`dropped ${paths.join()} ${own ? "own" : "copy"}`);
    },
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
  const first = () => {
    const body = bodies.get("wayland-1");
    if (!body) throw new Error("window 1 is not here");
    return body;
  };
  /** The desktop gives window 1 a frame at once. */
  const step = (frame: Partial<Body["frame"]>) => {
    place(first(), { ...first().frame, ...frame });
  };
  /** Window 1 is pulled to a frame by an edge, or animated there (null), as
   *  the renderer does it. */
  const pull = (frame: Partial<Body["frame"]>, edge: { x: -1 | 0 | 1; y: -1 | 0 | 1 } | null) => {
    const body = first();
    const paced = body.pacer?.frame({ ...body.frame, ...frame }, edge);
    if (!paced) throw new Error("nobody paces window 1");
    place(body, paced.frame);
    return paced.waiting;
  };
  const letGo = () => {
    first().pacer?.end();
    first().settled();
  };
  /** Where window 1 is, and how it shows its picture. */
  const shown = () => {
    const { left, top, width, height } = first().frame;
    return `${String(width)}x${String(height)} at ${String(left)},${String(top)}, ${held.get("wayland-1") ?? ""}`;
  };
  /** Popup `id` shows something, 10 right of and under `parent`. */
  const popup = (id: number, parent: number) => {
    const size = { width: 50, height: 50 };
    const geometry = { x: 0, y: 0, ...size };
    say({ type: "content", id, parent, dx: 10, dy: 10, ...size, geometry, buffer: size });
  };
  const settled = () => bodies.get("wayland-1")?.settled();
  return {
    calls,
    told,
    say,
    appear,
    dialog,
    draw,
    popup,
    make,
    clients,
    pointers,
    keys,
    pointing,
    typed,
    takesText: (on: boolean) => void (takesText = on),
    apps,
    allowed,
    starts,
    shut: (on: boolean) => void (shut = on),
    tooLarge: (id: number) => void large.add(`wayland-${String(id)}`),
    /** A press on window `id`'s own picture. */
    pressOn(id: number) {
      clients.press(() => {
        pointers.get(`wayland-${String(id)}`)?.({
          phase: "down",
          clientX: 5,
          clientY: 5,
          pointerId: 1,
          button: 0,
          buttons: 1,
        } as WaylandPointerSample);
      });
    },
    /** A key while window `id` has the keyboard. */
    typeInto(id: number) {
      const sample = {
        kind: "down",
        key: "a",
        modifiers: { ctrl: false, alt: false, shift: false, meta: false },
      } as WaylandKeySample;
      clients.key({ evdev: 30, down: true, repeat: false, time: 1 }, () => {
        keys.get(`wayland-${String(id)}`)?.(sample);
      });
    },
    pressLayer() {
      clients.press(() =>
        layerPointer?.({
          phase: "down",
          clientX: 5,
          clientY: 5,
          pointerId: 1,
          button: 0,
          buttons: 1,
        } as WaylandPointerSample),
      );
    },
    windowOf(id: number): WaylandWindow {
      for (const [window, key] of names) if (key === `wayland-${String(id)}`) return window;
      throw new Error(`the test has no window ${String(id)}`);
    },
    resizing,
    morphing,
    away,
    closing,
    held,
    framed,
    step,
    settled,
    pull,
    letGo,
    shown,
    drawing,
    unseen,
    slow: (ms: number) => void (pictureMs = ms),
    pictureShown: () => {
      layerShown();
    },
  };
}

test("a window that asked for the front before it was made comes forward once it is", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  // A program asks right after its first picture; its window is still made.
  say({ type: "focus-requested", id: 1, earned: true });
  expect(calls).toEqual([]);
  await make();
  expect(calls).toEqual(["active wayland-1", "keyboard 1"]);
});

/** Three windows of program 7, used in the order 2, 3, 1; the user is in 4. */
async function severalWindows() {
  const d = rig();
  for (const id of [1, 2, 3]) {
    d.appear(id, 7);
    await d.make();
  }
  d.appear(4, 8);
  await d.make();
  for (const id of [2, 3, 1, 4]) {
    d.windowOf(id).activate();
    await Bun.sleep(2);
  }
  d.calls.length = 0;
  const asks = (id: number) => {
    d.say({ type: "focus-requested", id, earned: false });
  };
  const forward = () => d.calls.filter((call) => call.startsWith("active "));
  return { ...d, asks, forward };
}

test("a program that is let forward comes with the window it asks for", async () => {
  const { clients, asks, forward } = await severalWindows();
  // It has no right to it by itself.
  const since = performance.now();
  asks(2);
  expect(forward()).toEqual([]);
  clients.raise(7, since);
  expect(forward()).toEqual(["active wayland-2"]);
  // It may ask after the word, too, and no other window comes before.
  clients.raise(7, performance.now());
  asks(3);
  expect(forward()).toEqual(["active wayland-2", "active wayland-3"]);
  await Bun.sleep(700);
  expect(forward()).toHaveLength(2);
  // Another program has nothing of it.
  asks(4);
  expect(forward()).toHaveLength(2);
});

test("a program that is let forward and asks for no window comes with its last used one", async () => {
  const { clients, forward } = await severalWindows();
  clients.raise(7, performance.now());
  expect(forward()).toEqual([]);
  await Bun.sleep(700);
  expect(forward()).toEqual(["active wayland-1"]);
});

test("the leave to come forward is for one window", async () => {
  const { clients, asks, forward, say, appear, make } = await severalWindows();
  clients.raise(7, performance.now());
  asks(2);
  asks(3);
  expect(forward()).toEqual(["active wayland-2"]);
  // What it asked for in vain is not its answer to what the user does later. Its
  // last used one came by itself: that was not its choice yet.
  say({ type: "focus-requested", id: 4, earned: true });
  clients.raise(7, performance.now());
  await Bun.sleep(700);
  expect(forward().slice(2)).toEqual(["active wayland-2"]);
  appear(5, 7);
  await make();
  asks(3);
  expect(forward().slice(3)).toEqual(["active wayland-5"]);
});

test("the leave to come forward ends when the user goes on elsewhere", async () => {
  const after = async (go: (d: Awaited<ReturnType<typeof severalWindows>>) => void) => {
    const d = await severalWindows();
    d.clients.raise(7, performance.now());
    await Bun.sleep(2);
    go(d);
    d.asks(2);
    await Bun.sleep(700);
    return d.forward();
  };
  expect(
    await after((d) => {
      d.pressOn(4);
    }),
  ).toEqual([]);
  expect(
    await after((d) => {
      d.typeInto(4);
    }),
  ).toEqual([]);
  // One more press on the icon it was opened with changes nothing.
  expect(
    await after((d) => {
      d.clients.press(() => {});
    }),
  ).toEqual(["active wayland-2"]);
  // Nor is it given for what they did before they went on.
  const d = await severalWindows();
  const since = performance.now();
  await Bun.sleep(2);
  d.pressOn(4);
  d.clients.raise(7, since);
  await Bun.sleep(700);
  expect(d.forward()).toEqual([]);
});

test("what a program asked of its window meanwhile is done in the order it asked", async () => {
  const { calls, told, say, appear, make } = rig();
  appear(1);
  say({ type: "maximize", id: 1, on: true }, { type: "minimize", id: 1 });
  await make();
  expect(calls).toEqual(["maximize wayland-1", "size 1 1000x700", "minimize wayland-1"]);
  // Never first that it is not what it asked to be.
  expect(told.filter((each) => each.startsWith("1 "))[0]).toBe("1 maximized");
});

test("a program that places its windows is told where each is, the user's moves too", async () => {
  const { told, say, appear, make, step, settled, shown } = rig();
  const places = () => told.filter((each) => !each.endsWith("plain"));
  appear(1);
  say({ type: "zoned", id: 1, x: 40, y: 60 });
  await make();
  expect(shown()).toStartWith("100x100 at 40,60");
  step({ left: 300 });
  settled();
  settled();
  // No program puts its window where it cannot be had again.
  say({ type: "zoned", id: 1, x: 5000, y: -50 });
  expect(places()).toEqual(["room 1000x670", "1 is at 40,60", "1 is at 300,60", "1 is at 976,0"]);
});

test("a program's next window has the keyboard when its last one had it", async () => {
  const { calls, say, appear, make } = rig();
  appear(1);
  await make();
  appear(2);
  await make();
  // The user is in another program.
  expect(calls.filter((call) => call.startsWith("keyboard"))).toEqual([]);
  say({ type: "focus-requested", id: 1, earned: true });
  calls.length = 0;
  appear(3);
  await make();
  expect(calls).toContain("keyboard 3");
});

test("a window that comes by itself leaves the keyboard where it is, once", async () => {
  const { calls, clients, say, appear, make } = rig();
  appear(1, 1);
  await make();
  say({ type: "focus-requested", id: 1, earned: true });
  calls.length = 0;
  clients.opensInactive(1, "Copying Files");
  // The user opens another one in that moment.
  appear(4, 1);
  say({ type: "title", id: 4, title: "Documents" });
  await make();
  expect(calls).toContain("keyboard 4");
  appear(2, 1);
  say({ type: "title", id: 2, title: "Copying Files" });
  await make();
  expect(calls).not.toContain("keyboard 2");
  // The user goes to it.
  say({ type: "focus-requested", id: 2, earned: true });
  expect(calls).toContain("keyboard 2");
  // The one after it is like any other.
  appear(3, 1);
  await make();
  expect(calls).toContain("keyboard 3");
});

test("behind the lock no program has the keyboard, and then the right one", async () => {
  const { calls, clients, say, appear, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1, earned: true });
  calls.length = 0;
  clients.lockChanged(true);
  expect(calls).toEqual(["keyboard nobody's"]);
  // One that opens meanwhile has to wait for it.
  appear(3);
  await make();
  expect(calls.filter((call) => call.startsWith("keyboard"))).toEqual(["keyboard nobody's"]);
  clients.lockChanged(false);
  expect(calls.at(-1)).toBe("keyboard 3");
});

test("the next window of a program whose question was answered comes to the front", async () => {
  const answered = async (
    between: (d: ReturnType<typeof rig>) => void = () => {},
    wait = 0,
    byKey = false,
  ) => {
    const now = spyOn(performance, "now");
    const d = rig();
    try {
      d.appear(1, 1);
      await d.make();
      // The question is its program's only window.
      d.appear(2, 2);
      await d.make();
      d.windowOf(2).activate();
      await Bun.sleep(2);
      if (byKey) d.typeInto(2);
      else d.pressOn(2);
      d.say({ type: "destroyed", id: 2 });
      // The desktop goes on with the window under it.
      d.windowOf(1).activate();
      await Bun.sleep(2);
      between(d);
      const real = performance.now();
      if (wait) now.mockImplementation(() => real + wait);
      d.calls.length = 0;
      d.appear(3, 2);
      await d.make();
      return d.calls.includes("active wayland-3");
    } finally {
      now.mockRestore();
    }
  };
  expect(await answered()).toBe(true);
  expect(await answered(undefined, 0, true)).toBe(true);
  expect(await answered(undefined, 4000)).toBe(true);
  // Too late to be what they wait for.
  expect(await answered(undefined, 6000)).toBe(false);
  // They went on elsewhere: in the other program, or on the desktop.
  expect(
    await answered((d) => {
      d.pressOn(1);
    }),
  ).toBe(false);
  expect(
    await answered((d) => {
      d.clients.press(() => {});
    }),
  ).toBe(false);
  expect(
    await answered((d) => {
      d.typeInto(1);
    }),
  ).toBe(false);
  // Another program's window is not the one.
  expect(
    await answered((d) => {
      d.appear(4, 4);
      void d.make();
    }),
  ).toBe(true);
});

test("a window closed by its button leaves the keyboard to its program's next one", async () => {
  const d = rig();
  d.appear(1, 1);
  d.appear(2, 2);
  await d.make();
  d.windowOf(2).activate();
  await Bun.sleep(2);
  // Its frame is the desktop's own: no program hears that press.
  d.clients.press(() => {});
  d.closing.get("wayland-2")?.();
  d.say({ type: "destroyed", id: 2 });
  d.windowOf(1).activate();
  d.appear(3, 2);
  await d.make();
  expect(d.calls).toContain("active wayland-3");
});

test("the main window comes to the front after the picture shown while a program starts", async () => {
  const started = async (typed: boolean) => {
    const d = rig();
    d.appear(1, 1);
    await d.make();
    d.windowOf(1).activate();
    d.pressOn(1);
    await Bun.sleep(2);
    d.appear(2, 2);
    d.say({ type: "focus-requested", id: 2, earned: true });
    await d.make();
    await Bun.sleep(2);
    // It goes by itself.
    d.say({ type: "destroyed", id: 2 });
    d.windowOf(1).activate();
    if (typed) d.typeInto(1);
    d.appear(3, 2);
    await d.make();
    return d.calls.includes("active wayland-3");
  };
  expect(await started(false)).toBe(true);
  expect(await started(true)).toBe(false);
});

test("a window a program opens by itself waits to be picked", async () => {
  const d = rig();
  d.appear(1, 1);
  d.appear(2, 2);
  await d.make();
  // The user is in program 1; a window of program 2 comes and goes behind it.
  d.windowOf(1).activate();
  await Bun.sleep(2);
  d.pressOn(1);
  d.say({ type: "destroyed", id: 2 });
  d.appear(3, 2);
  await d.make();
  expect(d.calls).not.toContain("active wayland-3");
  // It is not kept for later either: one window is waited for, once.
  d.windowOf(3).activate();
  d.pressOn(3);
  d.say({ type: "destroyed", id: 3 });
  d.windowOf(1).activate();
  d.appear(4, 2);
  await d.make();
  expect(d.calls).toContain("active wayland-4");
  d.windowOf(1).activate();
  d.appear(5, 2);
  await d.make();
  expect(d.calls).not.toContain("active wayland-5");
});

test("X11 windows wait for the next one of their own app, not of any", async () => {
  const next = async (appId: string) => {
    const d = rig();
    const x11 = (id: number, app: string) => {
      d.say({ type: "created", id, client: X11, pid: X11 }, { type: "app-id", id, appId: app });
      d.draw(id, 100, 100);
    };
    d.appear(1, 1);
    x11(2, "gimp");
    await d.make();
    d.windowOf(2).activate();
    await Bun.sleep(2);
    d.pressOn(2);
    d.say({ type: "destroyed", id: 2 });
    d.windowOf(1).activate();
    x11(3, appId);
    await d.make();
    return d.calls.includes("active wayland-3");
  };
  expect(await next("gimp")).toBe(true);
  expect(await next("xterm")).toBe(false);
});

test("an X11 window is of the program the user started, and has the keyboard if they waited", async () => {
  const x11 = async (appId: string, waited: boolean, starting = true) => {
    const { calls, say, appear, draw, make, clients, apps, starts } = rig();
    appear(1);
    await make();
    say({ type: "focus-requested", id: 1, earned: true });
    clients.press(() => {});
    await Bun.sleep(2);
    if (starting) starts.push({ id: "tux", label: "Tux", at: performance.now() });
    await Bun.sleep(2);
    if (!waited) clients.press(() => {});
    say({ type: "created", id: 2, client: X11, pid: X11 }, { type: "app-id", id: 2, appId });
    draw(2, 100, 100);
    await make();
    return [apps.get("wayland-2"), calls.includes("keyboard 2")];
  };
  expect(await x11("Unheard of 0.8", true)).toEqual(["tux", true]);
  expect(await x11("tux", true)).toEqual(["tux", true]);
  expect(await x11("Unheard of 0.8", false)).toEqual(["tux", false]);
  // It is another program's, or nothing was started.
  expect(await x11("xterm", true)).toEqual(["xterm", false]);
  expect(await x11("Unheard of 0.8", true, false)).toEqual(["Unheard of 0.8", false]);
});

test("a dialog larger than its window opens on the screen, and stays there as it grows", async () => {
  const desktop = rig();
  const { say, appear, draw, make, step } = desktop;
  const place = () => {
    const { left, top, width, height } = desktop.windowOf(2).frame();
    return [left, top, width, height];
  };
  appear(1);
  await make();
  step({ left: 20, top: 500 });
  say({ type: "created", id: 2, client: 1, pid: 1 }, { type: "parent", id: 2, parent: 1 });
  draw(2, 100, 100);
  await make();
  expect(place()).toEqual([20, 500, 100, 100]);
  // Its real size comes with the next picture. The screen is 1000 by 670.
  draw(2, 300, 200);
  expect(place()).toEqual([20, 470, 300, 200]);
  // Moved by the user, it is left alone.
  desktop.windowOf(2).setFrame({ left: -40, top: 600 });
  draw(2, 320, 200);
  expect(place()).toEqual([-40, 600, 320, 200]);
});

test("a window that had to be maximized to fit hears its size", async () => {
  const { calls, told, appear, make, tooLarge } = rig();
  tooLarge(1);
  appear(1);
  await make();
  expect(calls).toContain("size 1 1000x700");
  expect(told.at(-1)).toBe("1 maximized");
});

test("a dialog of a window at the edge opens inside the screen", async () => {
  const desktop = rig();
  const { say, appear, draw, make, step } = desktop;
  appear(1);
  await make();
  step({ left: -60, top: -30 });
  say({ type: "created", id: 2, client: 1, pid: 1 }, { type: "parent", id: 2, parent: 1 });
  draw(2, 100, 100);
  await make();
  expect(desktop.windowOf(2).frame()).toMatchObject({ left: 0, top: 0 });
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
  say({ type: "focus-requested", id: 1, earned: true });
  calls.length = 0;
  await dialog(3);
  expect(calls).toEqual(["wayland-3 belongs to wayland-1", "active wayland-3", "keyboard 3"]);
  // Its window gone, a dialog its program keeps stays.
  calls.length = 0;
  say({ type: "destroyed", id: 1 });
  expect(calls).toEqual([
    "wayland-2 belongs to none",
    "wayland-2 with a button",
    "wayland-3 belongs to none",
    "wayland-3 with a button",
    "close wayland-1",
  ]);
});

/** Window `id` belongs to `parent`. */
const child = (id: number, parent: number) => ({ type: "parent", id, parent }) as const;

/** Longer than a program has to give a closed window's palettes away. */
const LEFT_OVER = 1100;
const asked = (calls: readonly string[]) => calls.filter((call) => call.startsWith("asked"));

test("windows that belong to each other are ordinary ones, until that ends", async () => {
  const { calls, say, appear, make, clients } = rig();
  for (const id of [1, 2, 3]) appear(id, id);
  await make();
  say(child(2, 1), child(3, 2));
  expect(calls).toEqual(["wayland-2 belongs to wayland-1", "wayland-3 belongs to wayland-2"]);
  calls.length = 0;
  say(child(1, 3));
  expect([...calls].sort()).toEqual(
    [2, 3].flatMap((id) => [
      `wayland-${String(id)} belongs to none`,
      `wayland-${String(id)} with a button`,
    ]),
  );
  expect(clients.windows().map((each) => each.child)).toEqual([false, false, false]);
  calls.length = 0;
  say(child(1, 1));
  // One that belongs to itself holds up nobody else.
  expect(calls).toEqual(["wayland-2 belongs to wayland-1", "wayland-3 belongs to wayland-2"]);
  expect(clients.windows().map((each) => each.child)).toEqual([false, true, true]);
});

test("a window goes with the nearest one there is", async () => {
  const { calls, say, appear, draw, make } = rig();
  appear(1);
  await make();
  // Window 2 has nothing to show yet; window 9 is not known.
  say({ type: "created", id: 2, client: 1, pid: 1 }, child(2, 1));
  say({ type: "created", id: 3, client: 1, pid: 1 }, child(3, 2));
  say({ type: "created", id: 4, client: 1, pid: 1 }, child(4, 9));
  for (const id of [3, 4]) draw(id, 50, 50);
  await make();
  expect(calls).toEqual(["wayland-3 belongs to wayland-1"]);
  calls.length = 0;
  draw(2, 50, 50);
  await make();
  expect(calls).toEqual(["wayland-2 belongs to wayland-1", "wayland-3 belongs to wayland-2"]);
  calls.length = 0;
  // Gone by itself, it leaves what it had to its own window.
  say({ type: "destroyed", id: 2 });
  expect(calls).toEqual(["wayland-3 belongs to wayland-1", "close wayland-2"]);
  calls.length = 0;
  say({ type: "destroyed", id: 1 });
  expect(calls).toEqual([
    "wayland-3 belongs to none",
    "wayland-3 with a button",
    "close wayland-1",
  ]);
});

test("a window the user closes takes what belongs to it along, once it is gone", async () => {
  const { calls, say, appear, make, closing } = rig();
  for (const id of [1, 2, 3]) appear(id);
  await make();
  say(child(2, 1), child(3, 2));
  calls.length = 0;
  closing.get("wayland-1")?.();
  // It may still ask whether to save.
  expect(calls).toEqual(["asked 1 to close"]);
  say({ type: "destroyed", id: 1 });
  expect(asked(calls)).toEqual(["asked 1 to close"]);
  await Bun.sleep(LEFT_OVER);
  expect(asked(calls)).toEqual(["asked 1 to close", "asked 2 to close"]);
  say({ type: "destroyed", id: 2 });
  await Bun.sleep(LEFT_OVER);
  expect(asked(calls).at(-1)).toBe("asked 3 to close");
});

test("closing a window closes nothing its program still has a use for", async () => {
  const { calls, say, appear, make, closing } = rig();
  // Each program: two documents, or one, and a palette of the first.
  for (const [id, pid] of [
    [1, 1],
    [2, 1],
    [3, 1],
    [11, 2],
    [12, 2],
    [13, 2],
    // An X11 program with nothing else: asking may end it.
    [21, X11],
    [23, X11],
  ] as const)
    appear(id, pid);
  await make();
  say(child(3, 1), child(13, 11), child(23, 21));
  calls.length = 0;
  for (const id of [1, 11, 21]) {
    closing.get(`wayland-${String(id)}`)?.();
    say({ type: "destroyed", id });
  }
  // The first program gives its palette to its other document.
  say(child(3, 2));
  await Bun.sleep(LEFT_OVER);
  expect(asked(calls)).toEqual(["asked 1 to close", "asked 11 to close", "asked 21 to close"]);
});

test("two windows closed one after the other each take their palette along", async () => {
  const { calls, say, appear, make, closing } = rig();
  for (const id of [1, 2, 3, 4]) appear(id, 1);
  await make();
  say(child(3, 1), child(4, 2));
  calls.length = 0;
  for (const id of [1, 2]) {
    closing.get(`wayland-${String(id)}`)?.();
    say({ type: "destroyed", id });
    await Bun.sleep(300);
  }
  await Bun.sleep(LEFT_OVER);
  expect(asked(calls).slice(2)).toEqual(["asked 3 to close", "asked 4 to close"]);
});

test("a window that was kept after all takes nothing along when it goes later", async () => {
  const { calls, say, appear, make, closing, keys } = rig();
  for (const id of [1, 2]) appear(id);
  await make();
  say(child(2, 1));
  calls.length = 0;
  closing.get("wayland-1")?.();
  keys.get("wayland-1")?.({
    kind: "down",
    key: "a",
    code: "KeyA",
    location: 0,
    repeat: false,
    modifiers: { shift: false, alt: false, control: false, meta: false },
  } as WaylandKeySample);
  await Bun.sleep(2100);
  say({ type: "destroyed", id: 1 });
  await Bun.sleep(LEFT_OVER);
  expect(asked(calls)).toEqual(["asked 1 to close"]);
});

test("a dialog of a window out of sight leaves the keyboard where the user types", async () => {
  const { calls, say, appear, draw, make, away } = rig();
  for (const id of [1, 2]) appear(id);
  await make();
  say({ type: "focus-requested", id: 2, earned: true });
  const come = async (id: number) => {
    calls.length = 0;
    say({ type: "created", id, client: 1, pid: 1 }, child(id, 1));
    draw(id, 50, 50);
    await make();
  };
  away.add("wayland-1");
  await come(3);
  expect(calls).toEqual(["wayland-3 belongs to wayland-1", "wayland-1 asks"]);
  // In sight it is what the user asked for, from whichever window.
  away.clear();
  await come(4);
  expect(calls).toEqual(["wayland-4 belongs to wayland-1", "active wayland-4", "keyboard 4"]);
});

test("a dialog that comes while its window is out of sight has that one's button ask", async () => {
  const { calls, say, appear, draw, make, away } = rig();
  for (const id of [1, 2]) appear(id);
  await make();
  say(child(2, 1));
  calls.length = 0;
  away.add("wayland-1").add("wayland-2");
  say({ type: "created", id: 3, client: 1, pid: 1 }, child(3, 2));
  draw(3, 50, 50);
  await make();
  expect(calls).toEqual(["wayland-3 belongs to wayland-2", "wayland-1 asks"]);
});

test("a Yore app's sheet hangs from its window, which has the keyboard back when it goes", async () => {
  const { calls, say, appear, dialog, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1, earned: true });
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
  say({ type: "focus-requested", id: 3, earned: true });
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
  say({ type: "focus-requested", id: 1, earned: true });
  await make();
  expect(calls.slice(-2)).toEqual(["active wayland-2", "keyboard 2"]);
  // Gone, or no longer modal: the window has it.
  say({ type: "modal", id: 2, on: false });
  say({ type: "focus-requested", id: 1, earned: true });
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
  say({ type: "focus-requested", id: 2, earned: true });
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
    "let go at 300,10",
    "asked for the files",
    "dropped /a b copy",
  ]);
});

/** A desktop with window 1 of one program and 2 of another, and what is done
 *  to them. */
async function pointed() {
  const r = rig();
  for (const id of [1, 2]) {
    r.appear(id, id);
    await r.make();
  }
  const area = { x: 5, y: 6, width: 50, height: 40 };
  const sample = { clientX: 10, clientY: 10, pointerId: 1, buttons: 0 };
  const plain = { ctrl: false, alt: false, shift: false, meta: false };
  const tell = (window: number, phase: "move" | "down", button: number) =>
    r.pointers.get(`wayland-${String(window)}`)?.({
      ...sample,
      phase,
      button,
    } as WaylandPointerSample);
  r.pointing.length = 0;
  return {
    ...r,
    over: (window: number) => tell(window, "move", -1),
    press: (window: number) => {
      r.clients.press(() => tell(window, "down", 0));
    },
    asks: (id: number, locked = true) => {
      r.say({ type: "pointer-held", id, hold: { locked, area } });
    },
    key: (
      window: number,
      key: string,
      own: Partial<typeof plain> = {},
      does = () => {},
      how: Partial<KeyStroke> = {},
    ) => {
      r.clients.key({ evdev: 30, down: true, repeat: false, time: 0, ...how }, () => {
        does();
        r.keys.get(`wayland-${String(window)}`)?.({
          key,
          modifiers: { ...plain, ...own },
        } as WaylandKeySample);
      });
    },
    /** What was said since the last call. */
    said: () => r.pointing.splice(0),
  };
}

test("a held key is a program's only while the program has it", async () => {
  const d = await pointed();
  d.key(1, "a", {}, () => {}, { time: 5 });
  d.key(1, "a", {}, () => {}, { repeat: true, time: 405 });
  // A key the desktop keeps.
  d.key(1, "Meta", { meta: true }, () => {}, { time: 500 });
  d.key(1, "Meta", { meta: true }, () => {}, { repeat: true, time: 900 });
  expect(d.typed).toEqual(["30 down at 5", "30 held at 405", "30 down, kept at 500"]);
  d.clients.dispose();
});

test("a key of a visitor's keyboard writes its sign where the one here types another", async () => {
  const d = await pointed();
  const stroke = (evdev: number, sign: string, down = true) => {
    d.key(1, sign, {}, () => {}, { evdev, sign, down });
  };
  stroke(16, "a");
  stroke(16, "a", false);
  // Nobody was told of the key, nor that it went up; the next is one like any.
  stroke(16, "q");
  stroke(16, "q", false);
  // What the desktop keeps is not typed anywhere.
  d.key(1, "Meta", { meta: true }, () => {}, { evdev: 16, sign: "a" });
  expect(d.typed).toEqual(["wrote a", "16 down at 0", "16 up at 0", "16 down, kept at 0"]);
  d.clients.dispose();
});

test("a visitor's held key goes on and ends as it began, whatever takes text meanwhile", async () => {
  const d = await pointed();
  const stroke = (how: Partial<KeyStroke>) => {
    d.key(1, "a", {}, () => {}, { evdev: 16, sign: "a", ...how });
  };
  // Pressed, it opens a field: the program is told of every key it was told is down.
  d.takesText(false);
  stroke({});
  d.takesText(true);
  stroke({ repeat: true });
  stroke({ down: false, sign: "" });
  expect(d.typed.splice(0)).toEqual(["16 down at 0", "16 held at 0", "16 up at 0"]);
  // Written, and its field goes: nobody hears of a key that was never pressed.
  stroke({});
  stroke({ repeat: true });
  d.takesText(false);
  stroke({ repeat: true });
  stroke({ down: false, sign: "" });
  expect(d.typed.splice(0)).toEqual(["wrote a", "wrote a"]);
  // Nor does another window's field get the rest of it.
  d.takesText(true);
  stroke({});
  d.windowOf(1).activate();
  stroke({ repeat: true });
  stroke({ down: false, sign: "" });
  expect(d.typed).toEqual(["wrote a"]);
  d.clients.dispose();
});

test("a program holds the pointer from a press on its window until the desktop keeps a key", async () => {
  const d = await pointed();
  d.over(1);
  d.press(1);
  d.asks(1);
  d.clients.moved({ x: 10, y: 10 }, { x: 3, y: -4 });
  expect(d.said()).toEqual(["1 may hold", "locked", "went 3,-4"]);
  // The program's own key, then one of the desktop's.
  d.key(1, "a");
  expect(d.said()).toEqual([]);
  d.key(1, "Meta", { meta: true });
  expect(d.said()).toEqual(["0 may hold", "free"]);
  d.press(1);
  d.asks(1, false);
  expect(d.said()).toEqual(["1 may hold", "in 5,6,50,40"]);
  d.clients.dispose();
  expect(d.said()).toEqual(["free"]);
});

test("a hold granted but not told of yet goes with the desktop's key too", async () => {
  const d = await pointed();
  d.press(1);
  d.said();
  d.key(1, "Meta", { meta: true });
  expect(d.said()).toEqual(["0 may hold"]);
  // Its word comes after the user's.
  d.asks(1);
  expect(d.said()).toEqual(["0 may hold"]);
});

test("no program gets the pointer under the lock screen or a saver, nor by itself after", async () => {
  const d = await pointed();
  d.press(1);
  d.asks(1);
  d.said();
  d.shut(true);
  d.clients.freePointer();
  expect(d.said()).toEqual(["0 may hold", "free"]);
  d.press(1);
  d.clients.press(() => {
    d.windowOf(2).activate();
  });
  d.asks(1);
  expect(d.said()).toEqual(["0 may hold"]);
  d.shut(false);
  d.windowOf(1).activate();
  d.asks(1);
  expect(d.said()).toEqual(["0 may hold"]);
  d.press(1);
  expect(d.said()).toEqual(["1 may hold"]);
});

test("a window that comes forward on its own may not hold the pointer, one the user picks may", async () => {
  const d = await pointed();
  d.press(1);
  d.key(1, "Meta", { meta: true });
  d.windowOf(2).activate();
  d.said();
  // A program, or its other window, puts itself in front again.
  d.windowOf(1).activate();
  d.say({ type: "focus-requested", id: 2, earned: true });
  d.asks(2);
  expect(d.said()).toEqual(["0 may hold"]);
  // The taskbar, and a chord that switches windows.
  d.clients.press(() => {
    d.windowOf(1).activate();
  });
  expect(d.said()).toEqual(["1 may hold"]);
  d.key(1, "Tab", { alt: true, ctrl: true }, () => {
    d.windowOf(2).activate();
  });
  expect(d.said()).toEqual(["2 may hold"]);
});

test("a panel with the keyboard never holds the pointer", async () => {
  const d = await pointed();
  d.press(1);
  d.said();
  d.say({
    type: "layer",
    id: 9,
    pid: 9,
    level: "top",
    edges: { top: true, bottom: false, left: false, right: false },
    zone: 0,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    keys: "always",
    size: { width: 50, height: 20 },
  });
  d.draw(9, 50, 20);
  d.asks(9);
  expect(d.said()).toEqual(["1 may hold"]);
  d.pressLayer();
  d.asks(9);
  expect(d.said()).toEqual(["0 may hold", "0 may hold"]);
  d.press(1);
  d.said();
  // A key frees the pointer though the panel has the keyboard.
  d.key(1, "Meta", { meta: true });
  expect(d.said()).toEqual(["0 may hold"]);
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
  const dropped = () => calls.splice(0).filter((call) => call.startsWith("dropped"));
  expect(dropped()).toEqual(["dropped  copy"]);
  say({ type: "drag-started", files: false });
  // What the second was let go on hears at last that nothing comes.
  expect(dropped()).toEqual(["dropped  copy"]);
  clients.moved({ x: 10, y: 10 });
  clients.release({ x: 10, y: 10 }, () => undefined);
  expect(calls).toEqual(["over 1 10,10", "button 0 up"]);
});

test("a drag that is taken back is dropped nowhere, and the next one is as ever", async () => {
  const { calls, say, appear, make, clients } = rig();
  appear(1);
  await make();
  clients.letGo();
  expect(calls.filter((call) => /over|button/.test(call))).toEqual([]);
  say({ type: "drag-started", files: true });
  clients.moved({ x: 10, y: 10 });
  calls.length = 0;
  clients.letGo();
  expect(calls).toEqual(["over nothing", "button 0 up"]);
  say({ type: "drag-ended", taken: false });
  calls.length = 0;
  clients.letGo();
  expect(calls).toEqual([]);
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
  expect(calls).toEqual(["offered file:///a", "let go at 300,10", "dropped /a own", "button 0 up"]);
});

test("a program asked for on a window's behalf opens over it, while it is asked", async () => {
  const { calls, say, appear, make, clients } = rig();
  appear(1);
  await make();
  // There is no such window to open over.
  clients.openOver(7, "program")();
  say({ type: "focus-requested", id: 1, earned: true });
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

test("a wallpaper draws again once its picture was shown, and no sooner than it is let", async () => {
  const { say, draw, clients, drawing, slow, pictureShown } = rig();
  clients.showAs(9, "wallpaper", () => WHOLE);
  say({ type: "created", id: 1, client: 1, pid: 9 });
  draw(1, 1000, 700);
  pictureShown();
  pictureShown();
  // With a GPU: each time.
  expect(drawing.map(({ id }) => id)).toEqual([1, 1]);
  slow(40);
  pictureShown();
  expect(drawing).toHaveLength(2);
  await Bun.sleep(80);
  expect(drawing).toHaveLength(3);
  expect((drawing[2]?.at ?? 0) - (drawing[1]?.at ?? 0)).toBeGreaterThanOrEqual(38);
  // One that is gone is told nothing.
  slow(200);
  pictureShown();
  say({ type: "destroyed", id: 1 });
  await Bun.sleep(230);
  expect(drawing).toHaveLength(3);
});

test("while the screens are off no program is seen", async () => {
  const { appear, make, clients, unseen } = rig();
  appear(1);
  await make();
  expect([...unseen]).toEqual([]);
  clients.seen(false);
  expect([...unseen]).toEqual([1]);
  clients.seen(true);
  expect([...unseen]).toEqual([]);
});

test("Yore's own wallpaper is no window: it shows once it fills its screen, and hears no pointer", () => {
  const { calls, say, draw, clients } = rig();
  const release = clients.showAs(9, "wallpaper", () => WHOLE);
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

test("a wallpaper keeps to its own screen, and the keys are the one's that is pressed on", () => {
  const { calls, say, draw, clients } = rig();
  let right = { left: 600.4, top: 0, width: 399.6, height: 500 };
  clients.showAs(8, "wallpaper", () => ({ left: 0, top: 0, width: 600.4, height: 700 }));
  clients.showAs(9, "wallpaper", () => right);
  say({ type: "created", id: 1, client: 1, pid: 8 });
  say({ type: "created", id: 2, client: 2, pid: 9 });
  // Side by side with no gap, in whole pixels.
  expect(calls).toEqual(["size 1 600x700", "size 2 400x500"]);
  draw(1, 600, 700);
  draw(2, 400, 500);
  calls.length = 0;
  clients.moved({ x: 700, y: 100 }, { x: 1, y: 1 });
  clients.press(() => {});
  expect(calls).toContain("keyboard 2");
  calls.length = 0;
  right = { ...right, top: 200 };
  clients.displayChanged();
  expect(calls).toContain("at 600,200 400x500");
});

test("a launcher has the keyboard while it is up, and gives it back to the window", async () => {
  const { calls, say, appear, draw, make } = rig();
  appear(1);
  await make();
  say({ type: "focus-requested", id: 1, earned: true });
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
  expect(clients.keepsAwake()).toBeNull();
  appear(1);
  await make();
  expect(clients.keepsAwake()?.who).toBeString();
  say({ type: "inhibit", id: 1, on: false });
  expect(clients.keepsAwake()).toBeNull();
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

test("of two buttons that are down, a program hears that each is up", async () => {
  const { calls, say, appear, make, pointers } = rig();
  appear(1);
  await make();
  const pointer = (phase: "down" | "up" | "cancel", button: number) =>
    pointers.get("wayland-1")?.({ phase, pointerId: 7, button, clientX: 20, clientY: 5 });
  const said = () => calls.splice(0).filter((call) => call.startsWith("button"));
  for (const other of [2, 3]) {
    pointer("down", 0);
    pointer("down", other);
    pointer("up", other);
    pointer("up", 0);
    const name = `button ${String(other)}`;
    expect(said()).toEqual(["button 0 down", `${name} down`, `${name} up`, "button 0 up"]);
  }
  // A move of the window takes both, and neither is told of twice.
  pointer("down", 2);
  pointer("down", 0);
  say({ type: "move", id: 1 });
  pointer("up", 0);
  pointer("up", 2);
  expect(said()).toEqual(["button 2 down", "button 0 down", "button 2 up", "button 0 up"]);
  pointer("down", 0);
  pointer("cancel", -1);
  expect(said()).toEqual(["button 0 down", "button 0 up"]);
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
  clients.group(1, "Side", place, (side) => calls.push(`covered on the ${String(side)}`));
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
  expect(calls.filter((call) => call === "covered on the bottom")).toHaveLength(2);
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
    clients.group(id, "Main", place, () => {});
    await make();
  }
  const [first, second] = calls.filter((call) => call.startsWith("group"));
  expect(first).toBe("group wayland-1 program/g");
  expect(second).toBe("group wayland-2 program/g/2");
  // Nor by a name made to read as that one's.
  appear(3, 3);
  say({ type: "title", id: 3, title: "Main" });
  clients.group(3, "Main", { ...place, group: "g/2" }, () => {});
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
  say({ type: "focus-requested", id: 1, earned: true });
  calls.length = 0;
  say({ type: "fullscreen", id: 1, on: true });
  const told = () => calls.splice(0).filter((call) => call.endsWith("the taskbar"));
  expect(told()).toEqual(["covers the taskbar"]);
  appear(2, 2);
  await make();
  say({ type: "focus-requested", id: 2, earned: true });
  await make();
  expect(told()).toEqual(["shows the taskbar"]);
  say({ type: "focus-requested", id: 1, earned: true });
  expect(told()).toEqual(["covers the taskbar"]);
  say({ type: "destroyed", id: 1 });
  await make();
  expect(told()).toEqual(["shows the taskbar"]);
});

test("what a program puts over the taskbar is told, a menu of it too", () => {
  const { calls, say, draw } = rig();
  const told = () => calls.splice(0).filter((call) => call.endsWith("the taskbar"));
  const layer = (id: number, level: "overlay" | "top", zone: number, height: number) => {
    say({
      type: "layer",
      id,
      pid: 3,
      level,
      edges: { top: true, bottom: false, left: true, right: true },
      zone,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
      keys: "none",
      size: { width: 0, height },
    });
    draw(id, 1000, height);
  };
  // In the room that is left, it is beside the taskbar.
  layer(2, "overlay", 0, 100);
  expect(told()).toEqual([]);
  layer(3, "overlay", -1, 700);
  expect(told()).toEqual(["over the taskbar"]);
  say({ type: "destroyed", id: 3 });
  expect(told()).toEqual(["beside the taskbar"]);
  // A panel is under the taskbar, and what it opens is over it.
  layer(4, "top", -1, 700);
  expect(told()).toEqual([]);
  say({
    type: "content",
    id: 5,
    parent: 4,
    dx: 0,
    dy: 500,
    width: 100,
    height: 200,
    buffer: { width: 100, height: 200 },
    geometry: { x: 0, y: 0, width: 100, height: 200 },
  });
  expect(told()).toEqual(["over the taskbar"]);
  say({ type: "destroyed", id: 4 });
  say({ type: "destroyed", id: 5 });
  expect(told()).toEqual(["beside the taskbar"]);
});

/** Past what the desktop waits for a size, or an answer to one, to hold. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 160));

const CORNER = { x: 1, y: 1 } as const;

test("a pulled window has the size its program has drawn, not the one it is asked for", async () => {
  const { calls, appear, make, draw, pull, letGo, shown } = rig();
  appear(1);
  await make();
  calls.length = 0;
  pull({ width: 150, height: 120 }, CORNER);
  pull({ width: 200, height: 140 }, CORNER);
  // Told at once, and not there yet.
  expect(calls).toEqual(["size 1 150x120 so far", "size 1 200x140 so far"]);
  expect(shown()).toBe("100x100 at 0,0, 100x100 top left");
  draw(1, 150, 120);
  expect(shown()).toBe("150x120 at 0,0, 150x120 top left");
  letGo();
  expect(calls.at(-1)).toBe("size 1 200x140");
  expect(shown()).toBe("150x120 at 0,0, 150x120 top left");
  // However long the last one takes.
  await quiet();
  expect(shown()).toBe("150x120 at 0,0, 150x120 top left");
  draw(1, 200, 140);
  expect(shown()).toBe("200x140 at 0,0, 200x140 top left");
  // From then on its size is its own again.
  draw(1, 90, 90);
  expect(shown()).toBe("90x90 at 0,0, 90x90 top left");
});

test("an animated window goes from one picture to the next", async () => {
  const { calls, appear, make, draw, pull, letGo, shown, morphing } = rig();
  appear(1);
  await make();
  calls.length = 0;
  morphing.add("wayland-1");
  expect(pull({ left: -10, top: -5, width: 300, height: 200 }, null)).toBe(true);
  expect(shown()).toBe("100x100 at 0,0, 100x100 top left");
  draw(1, 300, 200);
  // It waits as long for a slow program's last picture.
  pull({ left: -20, top: -10, width: 500, height: 400 }, null);
  await Bun.sleep(ARRIVE_MS + 40);
  // Its place is that of the size it has.
  expect(pull({ left: -20, top: -10, width: 500, height: 400 }, null)).toBe(true);
  expect(shown()).toBe("300x200 at -10,-5, 300x200 top left");
  // One that is nearly there may be all the program will draw.
  draw(1, 495, 390);
  expect(pull({ left: -20, top: -10, width: 500, height: 400 }, null)).toBe(false);
  draw(1, 500, 400);
  expect(pull({ left: -20, top: -10, width: 500, height: 400 }, null)).toBe(false);
  morphing.delete("wayland-1");
  letGo();
  expect(shown()).toBe("500x400 at -20,-10, 500x400 top left");
  expect(calls).toEqual(["size 1 300x200 so far", "size 1 500x400 so far", "size 1 500x400"]);
});

test("a program that hangs does not hold its window back", async () => {
  const { say, appear, make, draw, pull, shown } = rig();
  appear(1);
  await make();
  pull({ width: 120, height: 110 }, CORNER);
  await Bun.sleep(STALL_MS + 60);
  // It may have chosen to keep its size: a terminal draws whole characters.
  expect(shown()).toBe("100x100 at 0,0, 100x100 top left");
  pull({ width: 200, height: 140 }, CORNER);
  await Bun.sleep(STALL_MS / 2);
  // One that is busy with its old size has not answered either.
  say({ type: "drawn", id: 1 });
  await Bun.sleep(STALL_MS / 2 + 60);
  expect(shown()).toBe("200x140 at 0,0, 100x100 top left");
  pull({ width: 220, height: 140 }, CORNER);
  expect(shown()).toBe("220x140 at 0,0, 100x100 top left");
  draw(1, 200, 140);
  expect(shown()).toBe("200x140 at 0,0, 200x140 top left");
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
  const { calls, appear, make, draw, pull, letGo, shown } = rig();
  appear(1);
  await make();
  // A terminal draws whole characters.
  pull({ width: 157, height: 103 }, CORNER);
  draw(1, 150, 100);
  expect(shown()).toBe("150x100 at 0,0, 150x100 top left");
  letGo();
  expect(calls.at(-1)).toBe("size 1 157x103");
  await quiet();
  expect(shown()).toBe("150x100 at 0,0, 150x100 top left");
  // It hears of its next state with the size it has.
  await Bun.sleep(LATE_MS);
  expect(calls.at(-1)).toBe("size 1 150x100");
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

test("a window pulled by its left or top edge keeps the others where they are", async () => {
  const { appear, make, draw, pull, shown } = rig();
  appear(1);
  await make();
  pull({ left: -57, width: 157 }, { x: -1, y: 0 });
  // Its picture still fills it.
  expect(shown()).toStartWith("100x100 at 0,0, 100x100");
  draw(1, 150, 100);
  expect(shown()).toBe("150x100 at -50,0, 150x100 top right");
  pull({ top: -20, height: 120 }, { x: 0, y: -1 });
  draw(1, 150, 120);
  expect(shown()).toBe("150x120 at -50,-20, 150x120 bottom left");
});

test("the open windows are told with whose they are, and can be asked to close", async () => {
  const { clients, appear, dialog, make, calls, say } = rig();
  appear(1);
  say({ type: "app-id", id: 1, appId: "computer.yore.Text" });
  appear(2, 7);
  await make();
  dialog(3, 2, false, "org.gimp");
  await make();
  // One whose window is not made yet is none the user knows of.
  appear(4, 9);
  expect(clients.windows().map(({ id, pid, own, child }) => [id, pid, own, child])).toEqual([
    [1, 1, true, false],
    [2, 7, false, false],
    [3, 1, false, true],
  ]);
  expect(clients.windows()[1]?.label).toBe("Program");
  clients.close(2);
  expect(calls.at(-1)).toBe("asked 2 to close");
});

test("a window's menus have the room beside the taskbar", async () => {
  const { calls, say, appear, make, popup } = rig();
  appear(1);
  say({ type: "zoned", id: 1, x: 300, y: 500 });
  await make();
  const roomFor = (id: number, parent: number) => {
    calls.length = 0;
    say({ type: "place-popup", id, parent, x: 10, y: 90, width: 60, height: 40 });
    return calls;
  };
  // In its parent's own coordinates.
  expect(roomFor(2, 1)).toEqual(["room for 2: 1000x670 at -300,-500"]);
  popup(2, 1);
  expect(roomFor(3, 2)).toEqual(["room for 3: 1000x670 at -310,-510"]);
  // A window over the whole screen covers the taskbar too.
  say({ type: "fullscreen", id: 1, on: true });
  expect(roomFor(4, 1)).toEqual(["room for 4: 1000x700 at 0,0"]);
});

test("a menu has the room of the screen it is opened on", async () => {
  const left = { left: 0, top: 0, width: 600, height: 700 };
  const right = { left: 600, top: 0, width: 400, height: 500 };
  const remove = installScreens({ read: () => [left, right], subscribe: () => () => {} });
  try {
    const { calls, say, appear, make } = rig((at) =>
      at && at.left + at.width / 2 >= 600 ? right : { ...left, height: 670 },
    );
    appear(1);
    // Across both: the menu is moved to the one that shows most of it.
    say({ type: "zoned", id: 1, x: 550, y: 100 });
    await make();
    calls.length = 0;
    say({ type: "place-popup", id: 2, parent: 1, x: 10, y: 0, width: 60, height: 40 });
    say({ type: "place-popup", id: 3, parent: 1, x: 30, y: 0, width: 60, height: 40 });
    expect(calls).toEqual(["room for 2: 600x670 at -550,-100", "room for 3: 400x500 at 50,-100"]);
  } finally {
    remove();
  }
});

test("a menu of a panel over the taskbar has the whole screen", () => {
  const { calls, say, draw } = rig();
  say({
    type: "layer",
    id: 2,
    pid: 3,
    level: "overlay",
    edges: { top: false, bottom: false, left: false, right: false },
    zone: 0,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    keys: "none",
    size: { width: 200, height: 100 },
  });
  draw(2, 200, 100);
  calls.length = 0;
  say({ type: "place-popup", id: 3, parent: 2, x: 0, y: 0, width: 60, height: 40 });
  expect(calls).toEqual(["room for 3: 1000x700 at -400,-285"]);
});

test("a popup never lies on the active window of another program", async () => {
  const d = rig();
  d.appear(1, 1);
  d.appear(2, 2);
  await d.make();
  d.windowOf(2).activate();
  const at = () => d.calls.filter((call) => call.startsWith("popup at")).at(-1);
  // Open before the other window asks something, and opened after.
  d.popup(3, 2);
  expect(at()).toBe("popup at 10,10");
  d.windowOf(1).activate();
  expect(at()).toBe("popup at -50,-50");
  d.popup(4, 2);
  expect(at()).toBe("popup at -50,-50");
  // Its own does, and one beside it.
  d.popup(5, 1);
  expect(at()).toBe("popup at 10,10");
  d.windowOf(2).setFrame({ left: 200, top: 0, width: 100, height: 100 });
  d.popup(4, 2);
  expect(at()).toBe("popup at 210,10");
});

test("a popup that cannot be placed costs itself, never the desktop or its window", async () => {
  const { calls, appear, make, popup, say } = rig();
  appear(1);
  await make();
  popup(2, 1);
  popup(3, 2);
  expect(calls).toEqual(["popup at 10,10", "popup at 20,20"]);
  calls.length = 0;
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    // Each opened from the other: there is no end to placing them.
    popup(2, 3);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(calls.slice(-2)).toEqual(["asked 2 to close", "popup gone"]);
    // What its program still says of it is not heard, until it lets go.
    calls.length = 0;
    popup(2, 3);
    say({ type: "destroyed", id: 2 });
    expect(calls).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
  // The rest goes on.
  say({ type: "maximize", id: 1, on: true });
  expect(calls).toContain("maximize wayland-1");
});

test("while a program asks for a permission its windows are known by it", async () => {
  const { clients, appear, make } = rig();
  appear(1, 1);
  appear(2, 2);
  appear(3, 2);
  await make();
  const asks = () => [1, 2, 3].filter((root) => clients.asksPermission(root as WidgetId));
  expect(asks()).toEqual([]);
  const answered = clients.askingPermission(2);
  const again = clients.askingPermission(2);
  expect(asks()).toEqual([2, 3]);
  answered();
  answered();
  expect(asks()).toEqual([2, 3]);
  again();
  expect(asks()).toEqual([]);
});

/** Window 1 of program 1, 100 by 100 in the corner, is the active one. */
async function asker() {
  const d = rig();
  d.appear(1, 1);
  d.appear(2, 2);
  await d.make();
  d.windowOf(2).setFrame({ left: 500, top: 0, width: 100, height: 100 });
  d.windowOf(1).activate();
  /** What program `pid` shows over the windows from the top left corner. */
  const overlay = (
    id: number,
    pid: number,
    {
      keys = "none",
      size = { width: 60, height: 40 },
      margin = { top: 0, right: 0, bottom: 0, left: 0 },
    }: Partial<LayerRequest> = {},
  ) => {
    d.say({
      type: "layer",
      id,
      pid,
      level: "overlay",
      edges: { top: true, bottom: false, left: true, right: false },
      zone: 0,
      margin,
      keys,
      size,
    });
    d.draw(id, size.width, size.height);
  };
  const lies = () => d.calls.splice(0).filter((call) => call.startsWith("lies at"));
  const windowOf = (id: number) => d.windowOf(id);
  return { ...d, overlay, lies, windowOf };
}

test("no overlay of another program's lies on a question about permission", async () => {
  const { clients, overlay, lies, popup, windowOf, settled, step } = await asker();
  overlay(8, 8);
  popup(9, 8);
  expect(lies()).toEqual([]);
  // Under the windows, and its menu just over it.
  const answered = clients.askingPermission(1);
  expect(lies()).toEqual(["lies at 49", "lies at 50"]);
  // One that comes meanwhile too, but not one of the program that asks.
  overlay(10, 8);
  expect(lies()).toEqual(["lies at 49"]);
  overlay(11, 1);
  expect(lies()).toEqual([]);
  // Back as soon as the user is in another window, or the question is elsewhere.
  windowOf(2).activate();
  expect(lies()).toEqual(["lies at 9999", "lies at 10000", "lies at 9999"]);
  windowOf(1).activate();
  expect(lies()).toHaveLength(3);
  step({ left: 300 });
  settled();
  expect(lies()).toEqual(["lies at 9999", "lies at 10000", "lies at 9999"]);
  step({ left: 0 });
  settled();
  expect(lies()).toHaveLength(3);
  answered();
  expect(lies()).toEqual(["lies at 9999", "lies at 10000", "lies at 9999"]);
});

test("what lies beside a question stays, and only its menu on the question goes under", async () => {
  const { clients, say, draw, popup, lies } = await asker();
  // A keyboard on the screen, along the bottom.
  say({
    type: "layer",
    id: 8,
    pid: 8,
    level: "overlay",
    edges: { top: false, bottom: true, left: true, right: true },
    zone: 200,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    keys: "none",
    size: { width: 0, height: 200 },
  });
  draw(8, 1000, 200);
  clients.askingPermission(1);
  popup(9, 8);
  expect(lies()).toEqual([]);
  const size = { width: 50, height: 50 };
  const geometry = { x: 0, y: 0, ...size };
  say({ type: "content", id: 9, parent: 8, dx: 10, dy: -450, ...size, geometry, buffer: size });
  expect(lies()).toEqual(["lies at 50"]);
});

test("an overlay under a question does not have the keyboard while it is there", async () => {
  const { clients, overlay, calls } = await asker();
  const keys = () => calls.splice(0).filter((call) => call.startsWith("keyboard"));
  overlay(8, 8, { keys: "always" });
  expect(keys().at(-1)).toBe("keyboard 8");
  const answered = clients.askingPermission(1);
  expect(keys()).toEqual(["keyboard 1"]);
  // One that comes meanwhile gets it when both are over the windows again.
  overlay(9, 8, { keys: "always" });
  expect(keys()).toEqual([]);
  answered();
  expect(keys()).toEqual(["keyboard 8", "keyboard 9"]);
});

test("another program's lock screen stays over a question, whose program hears that it is not seen", async () => {
  const { clients, say, overlay, lies, unseen } = await asker();
  const all = { width: 1000, height: 700 };
  clients.askingPermission(1);
  overlay(8, 8, { keys: "always", size: all });
  expect(lies()).toEqual([]);
  expect([...unseen]).toEqual([1]);
  say({ type: "destroyed", id: 8 });
  expect([...unseen]).toEqual([]);
  // Without the keyboard, or over a part of it, the question could be answered
  // under it.
  overlay(9, 8, { size: all });
  overlay(10, 8, { keys: "always" });
  expect(lies()).toEqual(["lies at 49", "lies at 49"]);
  expect([...unseen]).toEqual([]);
});

test("a question in a sheet on a sheet is kept clear, and hears of a lock screen", async () => {
  const { clients, say, dialog, make, windowOf, overlay, lies, unseen } = await asker();
  dialog(3, 1);
  await make();
  dialog(4, 1);
  await make();
  // It reaches past the window and the sheet it is on.
  windowOf(4).setFrame({ left: 200, top: 0, width: 100, height: 100 });
  windowOf(1).activate();
  lies();
  overlay(8, 8, { margin: { top: 0, right: 0, bottom: 0, left: 210 } });
  clients.askingPermission(1);
  expect(lies()).toEqual(["lies at 49"]);
  overlay(9, 8, { keys: "always", size: { width: 1000, height: 700 } });
  expect(lies()).toEqual([]);
  expect([...unseen].sort((a, b) => a - b)).toEqual([1, 3, 4]);
  say({ type: "destroyed", id: 9 });
  expect([...unseen]).toEqual([]);
  // The window it lay on has gone.
  say({ type: "destroyed", id: 4 });
  expect(lies()).toEqual(["lies at 9999"]);
});

test("a question that is not in front hears of what lies on it", async () => {
  const { clients, overlay, lies, unseen, windowOf } = await asker();
  clients.askingPermission(1);
  windowOf(2).activate();
  overlay(8, 8);
  expect(lies()).toEqual([]);
  expect([...unseen]).toEqual([1]);
  windowOf(1).activate();
  expect(lies()).toEqual(["lies at 49"]);
  expect([...unseen]).toEqual([]);
});

test("a window something goes wrong with keeps showing", async () => {
  const { calls, appear, make, say } = rig();
  appear(1);
  await make();
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    // The test's window has no `unmaximize`.
    say({ type: "maximize", id: 1, on: true }, { type: "maximize", id: 1, on: false });
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
  say({ type: "minimize", id: 1 });
  expect(calls).toContain("minimize wayland-1");
  expect(calls).not.toContain("asked 1 to close");
});

test("a window is made with the sizes its program allows, which say whether it may be maximized", async () => {
  const { say, draw, make, allowed } = rig();
  say(
    { type: "created", id: 1, client: 1, pid: 1 },
    { type: "limits", id: 1, minWidth: 1445, minHeight: 883, maxWidth: 1445, maxHeight: 883 },
  );
  draw(1, 1445, 883);
  await make();
  expect(allowed.get("wayland-1")).toMatchObject({ minWidth: 1445, maxWidth: 1445 });
});
