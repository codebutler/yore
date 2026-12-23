import { expect, test } from "bun:test";
import { signal, Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { AppLaunch } from "../../sdk/system/apps/internal/launching.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "../../sdk/system/windows/internal/desktop-window-binding.ts";
import {
  TOPIC_WINDOWS_CHANGED,
  TOPIC_WINDOW_OPENED,
} from "../../sdk/system/windows/internal/index.ts";
import { on } from "../../sdk/system/bus.ts";
import { createTaskButtons } from "./task-buttons-instance.ts";

const label = (node: WidgetNode): string | undefined => node.state.semantics.label;
const nodes = (root: WidgetNode): WidgetNode[] => [root, ...root.childNodes.flatMap(nodes)];

function taskbar({ endsLaunch }: { endsLaunch: "before the bar hears" | "later" }) {
  const host = recordingEnvironment(1024, false);
  const windows = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(windows);
  const launching = signal<readonly AppLaunch[]>([]);
  const end = (app: string) => {
    const first = launching.get().find(({ id }) => id === app);
    if (first) launching.set(launching.get().filter((each) => each !== first));
  };
  const heard = on(TOPIC_WINDOW_OPENED, (win: Window) => {
    if (endsLaunch === "before the bar hears") end(win.app() ?? "");
  });
  const nothing = () => {};
  const bar = createTaskButtons({
    desktopEnvironment: () => host.environment,
    appsById: {},
    listSemanticWindows: () => [...windows.windows()],
    onWindowsChanged: (callback) => on(TOPIC_WINDOWS_CHANGED, callback),
    isDesktopSwitching: () => false,
    closeWindow: nothing,
    minimizeWindow: nothing,
    restoreWindow: nothing,
    toggleMaximize: nothing,
    appPath: () => null,
    glyphForApp: () => null,
    isMobile: () => false,
    isQlPinned: () => Promise.resolve(false),
    pinToQuickLaunch: () => Promise.resolve(null),
    unpinFromQuickLaunch: () => Promise.resolve(),
    findPinByTarget: () => Promise.resolve(null),
    attachPreview: nothing,
    canPreview: () => false,
    isVertical: () => false,
    taskbarEdge: signal("bottom"),
    toggleShowDesktop: nothing,
    viewport: () => ({ width: 1024, height: 768 }),
    onWindowResize: () => nothing,
    scheduleFrame: (callback) => host.scheduler.frame(callback),
    launching,
  });
  const mounts = [host.environment.mount(bar)];
  /** The labels of the buttons and the ids of their widgets, in order. */
  const buttons = () =>
    nodes(bar)
      .filter((node) => / is starting$|^Window /.test(label(node) ?? ""))
      .map((node) => ({ id: node.id, label: label(node) }));
  return {
    launching,
    end,
    buttons,
    labels: () => buttons().map((each) => each.label),
    start(id: string) {
      launching.set([...launching.get(), { id, label: id }]);
    },
    open(app: string, name: string) {
      const win = new Window({ frame: { name, label: `Window ${name}` } });
      mounts.push(host.environment.mount(win));
      win.configure({ app });
      win.own(windows.register(win).unregister);
    },
    dispose() {
      heard();
      for (const mount of mounts.reverse()) mount.dispose();
      windows.dispose();
      release();
      host.environment.dispose();
    },
  };
}

for (const endsLaunch of ["before the bar hears", "later"] as const)
  test(`the button of a starting app becomes its window's (launch ends ${endsLaunch})`, () => {
    const bar = taskbar({ endsLaunch });
    try {
      bar.start("text");
      const [starting] = bar.buttons();
      expect(starting?.label).toBe("text is starting");
      bar.open("text", "Draft");
      expect(bar.buttons()).toEqual([{ id: starting?.id ?? -1, label: "Window Draft" }]);
      bar.end("text");
      expect(bar.buttons()).toEqual([{ id: starting?.id ?? -1, label: "Window Draft" }]);
    } finally {
      bar.dispose();
    }
  });

test("a starting app keeps its place when a later one opens first", () => {
  const bar = taskbar({ endsLaunch: "before the bar hears" });
  try {
    bar.open("calc", "Calc");
    bar.start("text");
    bar.start("mail");
    const before = bar.buttons().map(({ id }) => id);
    bar.open("mail", "Inbox");
    expect(bar.labels()).toEqual(["Window Calc", "text is starting", "Window Inbox"]);
    bar.open("text", "Draft");
    expect(bar.labels()).toEqual(["Window Calc", "Window Draft", "Window Inbox"]);
    expect(bar.buttons().map(({ id }) => id)).toEqual(before);
  } finally {
    bar.dispose();
  }
});

test("each start of one app gives its place to a window of its own", () => {
  const bar = taskbar({ endsLaunch: "before the bar hears" });
  try {
    bar.start("text");
    bar.start("text");
    const before = bar.buttons().map(({ id }) => id);
    expect(before.length).toBe(2);
    bar.open("text", "One");
    expect(bar.labels()).toEqual(["Window One", "text is starting"]);
    bar.open("text", "Two");
    expect(bar.labels()).toEqual(["Window One", "Window Two"]);
    expect(bar.buttons().map(({ id }) => id)).toEqual(before);
    // A third window finds no place kept for it, and makes its own.
    bar.open("text", "Three");
    expect(bar.labels()).toEqual(["Window One", "Window Two", "Window Three"]);
  } finally {
    bar.dispose();
  }
});

test("a start that shows no window closes up and goes, unless its window comes meanwhile", async () => {
  const bar = taskbar({ endsLaunch: "later" });
  try {
    bar.start("text");
    bar.start("mail");
    const mail = bar.buttons()[1]?.id ?? -1;
    bar.end("text");
    bar.end("mail");
    expect(bar.labels()).toEqual(["text is starting", "mail is starting"]);
    bar.open("mail", "Inbox");
    await Bun.sleep(220);
    expect(bar.buttons()).toEqual([{ id: mail, label: "Window Inbox" }]);
  } finally {
    bar.dispose();
  }
});
