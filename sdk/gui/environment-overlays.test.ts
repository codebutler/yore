import { fixturePromise } from "../std/testing/promise.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "./test-environment.ts";
import { Box } from "./internal/widgets/box.ts";
import { Surface } from "./internal/widgets/surface.ts";
import { Popover } from "./internal/widgets/popover.ts";
import { openListbox } from "./internal/widgets/listbox.ts";
import { Overlay } from "./internal/widgets/overlay.ts";
import { openMenu, isMenuTarget } from "./internal/menu-engine.ts";
import { Menu } from "./internal/menu-tree.ts";
import type { KeyInput } from "../platform/keyboard.ts";

const key = (value: string): KeyInput => ({
  kind: "down",
  key: value,
  code: value,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});
const ignoredKey = { nativeDefault: "allow", propagation: "continue" } as const;
const consumedKey = { nativeDefault: "suppress", propagation: "stop" } as const;
const rectangle = {
  type: "rect",
  rect: { left: 0, top: 0, right: 60, bottom: 30, width: 60, height: 30 },
} as const;
// Drain promise continuations separately from the host's deterministic jobs.
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("surfaces and popovers mount and dismiss within the explicitly selected environment", () => {
  const a = recordingEnvironment(100),
    b = recordingEnvironment(500);
  try {
    const surface = new Surface().open(a.environment);
    b.renderer.commandResults.push(rectangle);
    const popover = new Popover({
      anchor: { left: 95, right: 100, top: 10, bottom: 20 },
      content: new Box().text("Popup"),
    }).openOverlay(b.environment);
    expect(widgetKernel(surface).environment).toBe(a.environment);
    expect(widgetKernel(popover).environment).toBe(b.environment);
    expect(a.keyboard.dispatch(key("Escape"))).toEqual(ignoredKey);
    expect(popover.lifecycle).toBe("mounted");
    expect(b.keyboard.dispatch(key("Escape"))).toEqual(consumedKey);
    expect(popover.lifecycle).toBe("disposed");
    expect(a.environment.mountedRoots).toBe(1);
    surface.close();
    expect(a.environment.mountedRoots).toBe(0);
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
});

test("a press any root reports dismisses popovers in every root of the environment", () => {
  const host = recordingEnvironment(100);
  try {
    const trigger = new Box();
    host.environment.mount(trigger);
    host.renderer.commandResults.push(rectangle);
    const popover = new Popover({
      anchor: { left: 95, right: 100, top: 10, bottom: 20 },
      content: new Box().text("Popup"),
      trigger,
    }).openOverlay(host.environment);
    const heard: number[] = [];
    const listener = new Box()
      .outsidePress(true)
      .onOutsidePress((sample) => void heard.push(sample.x));
    host.environment.mount(listener);
    const [pressed, , other] = host.renderer.mounts;
    expect(pressed.root.id).toBe(trigger.id);
    expect(other.root.id).toBe(listener.id);
    // The trigger's own press is not outside: its click toggles the popover.
    pressed.inputs.pointerDown({ press: 1, clientX: 5, clientY: 5, targetWidgets: [trigger.id] });
    expect(popover.lifecycle).toBe("mounted");
    expect(heard).toEqual([5]);
    // A renderer that reports one physical press from several roots (each
    // DOM tree listens on the document) is heard once.
    other.inputs.pointerDown({ press: 1, clientX: 5, clientY: 5, targetWidgets: [] });
    expect(heard).toEqual([5]);
    pressed.inputs.pointerDown({ press: 2, clientX: 7, clientY: 5, targetWidgets: [] });
    expect(popover.lifecycle).toBe("disposed");
    expect(heard).toEqual([5, 7]);
  } finally {
    host.environment.dispose();
  }
});

test("listbox placement and highlight jobs use their owner and stop on disposal", () => {
  const host = recordingEnvironment(100);
  try {
    const anchor = new Box();
    host.environment.mount(anchor);
    const listbox = openListbox({ anchor }, host.environment);
    host.renderer.commandResults.push(
      // The anchor, measured where the list is placed; then the list.
      { type: "rect", rect: { left: 95, top: 10, right: 100, bottom: 20, width: 5, height: 10 } },
      { type: "rect", rect: { left: 0, top: 0, right: 60, bottom: 30, width: 60, height: 30 } },
    );
    listbox
      .rows([1, 2].map((item) => new Box().text(String(item))))
      .highlight(0)
      .highlight(1);
    expect(listbox.state.layout.left).toEqual({ unit: "px", value: 32 });
    host.scheduler.flush();
    expect(
      host.renderer.commands.filter((command) => command.type === "scroll-into-view"),
    ).toHaveLength(1);
    listbox.highlight(0);
    listbox.close();
    host.scheduler.flush();
    expect(
      host.renderer.commands.filter((command) => command.type === "scroll-into-view"),
    ).toHaveLength(1);
  } finally {
    host.environment.dispose();
  }
});

test("overlay escape routing and animated teardown release callbacks and pending jobs", async () => {
  const host = recordingEnvironment(320, false);
  let dismissed = 0;
  const overlay = new Overlay({ dismissOnEscape: true })
    .onDismiss(() => dismissed++)
    .open(host.environment);
  expect(host.keyboard.dispatch(key("Escape"))).toEqual(consumedKey);
  expect(dismissed).toBe(1);
  overlay.enter({ opacity: 0 }, 100);
  host.scheduler.advance(16);
  const finished = overlay.exit({ opacity: 0 }, 100);
  host.environment.dispose();
  await finished;
  expect(host.scheduler.pending).toBe(0);
  expect(host.keyboard.dispatch(key("Escape"))).toEqual(ignoredKey);
});

test("menu stacks and keyboard selection are independent across environments", async () => {
  const a = recordingEnvironment(180),
    b = recordingEnvironment(480);
  const activated: string[] = [];
  try {
    a.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    b.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    const first = openMenu(
      { items: [{ label: "First", action: () => activated.push("first") }] },
      a.environment,
    );
    openMenu(
      { items: [{ label: "Second", action: () => activated.push("second") }] },
      b.environment,
    );
    await settle();
    expect(a.environment.mountedRoots).toBe(1);
    expect(b.environment.mountedRoots).toBe(1);
    expect(a.keyboard.dispatch(key("Enter"))).toEqual(consumedKey);
    await settle();
    expect(activated).toEqual(["first"]);
    expect(a.environment.mountedRoots).toBe(0);
    expect(b.environment.mountedRoots).toBe(1);
    expect(b.keyboard.dispatch(key("Enter"))).toEqual(consumedKey);
    await settle();
    expect(activated).toEqual(["first", "second"]);
    first.close();
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
});

test("failed popover placement releases its mount and keyboard handler", () => {
  const host = recordingEnvironment();
  try {
    expect(() =>
      new Popover({
        anchor: { left: 0, right: 0, top: 0, bottom: 0 },
        content: new Box(),
      }).openOverlay(host.environment),
    ).toThrow("no measurement");
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.keyboard.dispatch(key("Escape"))).toEqual(ignoredKey);
  } finally {
    host.environment.dispose();
  }
});

test("stale menu requests and disposed environments cannot mount late results", async () => {
  const host = recordingEnvironment();
  let resolveOld!: (items: { label: string }[]) => void;
  const oldItems = new Promise<{ label: string }[]>((resolve) => {
    resolveOld = resolve;
  });
  const old = openMenu({ items: () => oldItems }, host.environment);
  const current = openMenu({ items: [{ label: "Current" }] }, host.environment);
  await settle();
  resolveOld([{ label: "Old" }]);
  await settle();
  old.close();
  expect(host.renderer.mounts).toHaveLength(1);
  expect(host.environment.mountedRoots).toBe(1);
  let resolveLate!: (items: { label: string }[]) => void;
  openMenu(
    {
      items: () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    },
    host.environment,
  );
  host.environment.dispose();
  resolveLate([{ label: "Late" }]);
  await settle();
  current.close();
  expect(host.renderer.mounts).toHaveLength(1);
  expect(host.environment.mountedRoots).toBe(0);
});

test("a submenu owns fast keyboard input before renderer readiness completes", async () => {
  const host = recordingEnvironment(800);
  let ready!: () => void;
  const pending = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let requests = 0,
    activated = 0;
  host.renderer.whenReady = () => (++requests === 1 ? Promise.resolve() : pending);
  host.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
  try {
    openMenu(
      {
        items: [
          {
            label: "Parent",
            items: () => fixturePromise(() => [{ label: "Child", action: () => activated++ }]),
          },
        ],
      },
      host.environment,
    );
    await settle();
    expect(host.keyboard.dispatch(key("ArrowRight"))).toEqual(consumedKey);
    await settle();
    expect(host.environment.mountedRoots).toBe(2);
    expect(requests).toBe(2);
    expect(host.keyboard.dispatch(key("Enter"))).toEqual(consumedKey);
    await settle();
    expect(activated).toBe(1);
    expect(host.environment.mountedRoots).toBe(0);
    ready();
    await settle();
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    ready();
    host.environment.dispose();
  }
});

test("menu outside-press exemptions use surfaces from the same environment", async () => {
  const a = recordingEnvironment(800),
    b = recordingEnvironment(800);
  try {
    a.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    b.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    openMenu({ items: [{ label: "Parent", items: [{ label: "Child" }] }] }, a.environment);
    openMenu({ items: [{ label: "Independent" }] }, b.environment);
    await settle();
    a.renderer.commandResults.push({ type: "none" }, rectangle, rectangle, rectangle, rectangle);
    a.keyboard.dispatch(key("ArrowRight"));
    await settle();
    const root = a.renderer.mounts[0].root.id,
      child = a.renderer.mounts[1].root.id;
    const unrelated = b.renderer.mounts[0].root.id;
    expect(isMenuTarget(a.environment, [child])).toBe(true);
    expect(isMenuTarget(a.environment, [unrelated])).toBe(false);
    a.renderer.emit(
      { type: "outside-press", id: root, clientX: 5, clientY: 5, targetWidgets: [child] },
      a.renderer.mounts[0],
    );
    await settle();
    expect(a.environment.mountedRoots).toBe(2);
    a.renderer.emit(
      { type: "outside-press", id: root, clientX: 5, clientY: 5, targetWidgets: [unrelated] },
      a.renderer.mounts[0],
    );
    await settle();
    expect(a.environment.mountedRoots).toBe(0);
    expect(b.environment.mountedRoots).toBe(1);
    expect(isMenuTarget(a.environment, [child])).toBe(false);
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
});

test("a menu row's &x chooses it; a letter several rows mark takes turns", async () => {
  const host = recordingEnvironment(480);
  const activated: string[] = [];
  try {
    host.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    openMenu(
      {
        items: [
          { label: "&Open", action: () => activated.push("open") },
          { label: "Save && Close", action: () => activated.push("close") },
          { label: "E&xit", action: () => activated.push("exit") },
          { label: "&Save", action: () => activated.push("save") },
          { label: "&Settings", action: () => activated.push("settings") },
        ],
      },
      host.environment,
    );
    await settle();
    // Two rows mark S: the key highlights, Enter chooses.
    expect(host.keyboard.dispatch(key("s"))).toEqual(consumedKey);
    expect(activated).toEqual([]);
    expect(host.keyboard.dispatch(key("x"))).toEqual(consumedKey);
    await settle();
    expect(activated).toEqual(["exit"]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    host.environment.dispose();
  }
});

test("an open Menu follows its tree: items filled late, and a change above an open submenu", async () => {
  const host = recordingEnvironment(480);
  const picked: string[] = [];
  try {
    host.renderer.commandResults.push({ type: "none" }, rectangle, rectangle);
    const file = new Menu("File");
    const recent = new Menu("Recent").add(new Menu("a.txt").onClick(() => picked.push("a")));
    // A handler that answers a moment later, as a script's does from its thread.
    file.onOpen(() => {
      queueMicrotask(() => {
        file.clear();
        file.add(new Menu("New").onClick(() => picked.push("new"))).add(recent);
      });
    });
    openMenu({ items: file }, host.environment);
    await settle();
    // The rows arrived after the menu opened; the keys reach them.
    expect(host.keyboard.dispatch(key("End"))).toEqual(consumedKey);
    host.renderer.commandResults.push({ type: "none" }, rectangle, rectangle, rectangle, rectangle);
    expect(host.keyboard.dispatch(key("ArrowRight"))).toEqual(consumedKey);
    await settle();
    expect(host.environment.mountedRoots).toBe(2);
    // A change to the level above redraws it; the open submenu stays open
    // and keeps the keys.
    file.items()[0].text("New File");
    await settle();
    expect(host.environment.mountedRoots).toBe(2);
    expect(host.keyboard.dispatch(key("Enter"))).toEqual(consumedKey);
    await settle();
    expect(picked).toEqual(["a"]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    host.environment.dispose();
  }
});

test("popover placement follows its anchor inside an offset pane", () => {
  const host = recordingEnvironment(800);
  const size = {
    type: "rect",
    rect: { left: 0, top: 0, right: 60, bottom: 30, width: 60, height: 30 },
  } as const;
  host.renderer.commandResults.push(size);
  const popup = new Popover({
    anchor: { left: 280, right: 285, top: 180, bottom: 190 },
    boundary: { left: 100, right: 300, top: 80, bottom: 200 },
    content: new Box().text("Inside the pane"),
  }).openOverlay(host.environment);
  try {
    expect(widgetKernel(popup).state.layout.left).toEqual({ unit: "px", value: 236 });
    expect(widgetKernel(popup).state.layout.top).toEqual({ unit: "px", value: 150 });
    host.renderer.commandResults.push(size);
    popup.anchor(
      { left: 120, right: 121, top: 90, bottom: 100 },
      { left: 100, right: 300, top: 80, bottom: 200 },
    );
    expect(widgetKernel(popup).state.layout.left).toEqual({ unit: "px", value: 120 });
    expect(widgetKernel(popup).state.layout.top).toEqual({ unit: "px", value: 100 });
    host.renderer.commandResults.push(size);
    popup.anchor(
      { left: 780, right: 900, top: 280, bottom: 300 },
      { left: 600, right: 1000, top: 80, bottom: 400 },
    );
    expect(widgetKernel(popup).state.layout.left).toEqual({ unit: "px", value: 736 });
    expect(widgetKernel(popup).state.layout.top).toEqual({ unit: "px", value: 206 });
    expect(host.environment.mountedRoots).toBe(1);
  } finally {
    host.environment.dispose();
  }
});
