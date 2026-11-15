import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import type { WindowFrameContextHandler } from "../../../platform/renderer/window-frame-contract.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { installDesktopArea } from "../../../platform/desktop-area.ts";
import { windowFrameNode } from "./frame-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Window, windowSystem } from "../widgets/window.ts";
import { WindowTitleIcon } from "./title-icon.ts";
import { setShortcutPlatform, shortcutPlatform } from "../../shortcuts.ts";

const box = { left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100 };
const titleBox = { left: 100, top: 10, right: 200, bottom: 30, width: 100, height: 20 };
const iconBox = { left: 110, top: 12, right: 126, bottom: 28, width: 16, height: 16 };
const plain = { shift: false, alt: false, ctrl: false, meta: false };

function find(node: WidgetNode, test: (node: WidgetNode) => boolean): WidgetNode | undefined {
  if (test(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child, test);
    if (found) return found;
  }
}

function fixture() {
  const host = recordingEnvironment(800);
  const command = host.renderer.command.bind(host.renderer);
  const contexts: WindowFrameContextHandler[] = [];
  const win = new Window({
    frame: { name: "notes.txt", document: true, documentIcon: "px-file-text" },
  });
  const frame = windowFrameNode(win);
  const title = requiredFixtureValue(
    find(frame, (node) => node.kind === "window-title"),
    'sdk/gui/internal/window-frame/title-icon.test.ts requires find(frame, (node) => node.kind === "window-title")',
  );
  const icon = requiredFixtureValue(
    find(frame, (node) => node instanceof WindowTitleIcon),
    "sdk/gui/internal/window-frame/title-icon.test.ts requires find(frame, (node) => node instanceof WindowTitleIcon)",
  );
  host.renderer.command = (tree, request) => {
    // The pill measures as the title box (the icon's press reports its own).
    if (request.type === "measure") return { type: "rect", rect: titleBox };
    if (request.type === "window-frame" && request.command.type === "on-context-menu") {
      contexts.push(request.command.handler);
      return { type: "window-frame", result: { type: "dispose", dispose: () => {} } };
    }
    return command(tree, request);
  };
  win.addCommand(new Command("window.close", "Close").group("Window"));
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const tree = host.renderer.mounts[0];
  const emit = (event: WidgetEvent) => host.renderer.emit(event, tree);
  const pressIcon = (clickCount: number, modifiers = plain) =>
    emit({
      type: "press",
      id: icon.id,
      button: 0,
      clientX: 118,
      clientY: 20,
      clickCount,
      bounds: iconBox,
      modifiers,
    });
  const rightClick = (sample: { titlebar: boolean; titleIcon: boolean }) => {
    let answer: unknown;
    for (const handler of contexts) answer = handler({ x: 118, y: 20, ...sample }) ?? answer;
    return answer;
  };
  const menus: { x: number; y: number }[] = [];
  const frameMenus: { x: number; y: number }[] = [];
  return { host, win, title, icon, emit, pressIcon, rightClick, menus, frameMenus, box };
}

function withRoom<T>(run: () => T): T {
  const off = installDesktopArea({
    workArea: () => ({ left: 0, top: 0, width: 800, height: 240 }),
    normalFrame: () => null,
  });
  try {
    return run();
  } finally {
    off();
  }
}

test("the document icon is a drag-blocking frame part the renderers can find", () => {
  const { host, icon } = fixture();
  try {
    const state = widgetKernel(icon).state;
    // A press on it never moves the window; the renderers report a
    // right-click on it as the icon's.
    expect(state.interactions.dragBlock).toBe(true);
    expect(state.content.windowTitleIcon).toBe(true);
  } finally {
    host.environment.dispose();
  }
});

test("a click on the icon opens the palette under the title; double-click is the title's", () => {
  withRoom(() => {
    const { host, win, title, pressIcon } = fixture();
    const titlePresses: number[] = [];
    widgetKernel(title).onPressEvent((event) => void titlePresses.push(event.clickCount));
    try {
      pressIcon(1);
      const palette = windowSystem(win).commandPalette();
      expect(palette).not.toBeNull();
      // Hung under the title pill, not under the icon.
      const top = widgetKernel(
        requiredFixtureValue(
          palette,
          "a click on the icon opens the palette under the title; double-click is the title's requires palette",
        ),
      ).snapshot().state.layout.top;
      expect(top).toEqual({ unit: "px", value: titleBox.bottom + 2 });
      pressIcon(2);
      // The double-click's second press closes it; the title's own handlers
      // (a document's rename) hear both presses.
      expect(windowSystem(win).commandPalette()).toBeNull();
      expect(titlePresses).toEqual([1, 2]);
    } finally {
      host.environment.dispose();
    }
  });
});

test("⌘-click on the icon opens its menu, not the palette", () => {
  const { host, win, pressIcon, menus } = fixture();
  try {
    windowSystem(win).setTitleIconProxy({
      drag: { paths: () => ["/Home/Documents/notes.txt"] },
      menu: (point) => menus.push(point),
    });
    pressIcon(1, { ...plain, meta: true });
    expect(menus).toEqual([{ x: iconBox.left, y: iconBox.bottom }]);
    expect(windowSystem(win).commandPalette()).toBeNull();
    // Ctrl is the same key off a Mac.
    pressIcon(1, { ...plain, ctrl: true });
    expect(menus).toHaveLength(2);
  } finally {
    host.environment.dispose();
  }
});

test("a right-click on the icon opens its menu; elsewhere on the title, the Window menu", () => {
  const { host, win, rightClick, menus, frameMenus } = fixture();
  try {
    windowSystem(win).onFrameMenu((point) => frameMenus.push(point));
    const off = windowSystem(win).setTitleIconProxy({
      drag: { paths: () => [] },
      menu: (point) => menus.push(point),
    });
    expect(rightClick({ titlebar: true, titleIcon: true })).toEqual({ type: "prevent-default" });
    expect(menus).toEqual([{ x: 118, y: 20 }]);
    expect(frameMenus).toEqual([]);
    rightClick({ titlebar: true, titleIcon: false });
    expect(frameMenus).toEqual([{ x: 118, y: 20 }]);
    expect(menus).toHaveLength(1);
    // Without a proxy the icon is just the titlebar's.
    off();
    rightClick({ titlebar: true, titleIcon: true });
    expect(frameMenus).toHaveLength(2);
    expect(menus).toHaveLength(1);
  } finally {
    host.environment.dispose();
  }
});

test("a modal holding the window keeps the icon's menu shut", () => {
  const { host, win, pressIcon, rightClick, menus } = fixture();
  try {
    windowSystem(win).setTitleIconProxy({ drag: { paths: () => [] }, menu: (p) => menus.push(p) });
    windowSystem(win).blockTitlePress(() => true);
    pressIcon(1, { ...plain, meta: true });
    rightClick({ titlebar: true, titleIcon: true });
    expect(menus).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});

test("dragging the icon is a file drag of the proxy's paths", () => {
  const { host, win, icon, emit } = fixture();
  try {
    const started: (readonly string[])[] = [];
    windowSystem(win).setTitleIconProxy({
      drag: {
        paths: () => ["/Home/Documents/Text/notes.txt"],
        onStart: (paths) => started.push(paths),
      },
      menu: () => {},
    });
    expect(widgetKernel(icon).state.interactions.fileDragSource).toBe(true);
    expect(emit({ type: "file-drag-start", id: icon.id })).toMatchObject({
      type: "file-drag-start",
      paths: ["/Home/Documents/Text/notes.txt"],
    });
    expect(started).toEqual([["/Home/Documents/Text/notes.txt"]]);
  } finally {
    host.environment.dispose();
  }
});

test("removing the proxy ends the icon's file drag", () => {
  const { host, win, icon } = fixture();
  try {
    const off = windowSystem(win).setTitleIconProxy({ drag: { paths: () => [] }, menu: () => {} });
    off();
    expect(widgetKernel(icon).state.interactions.fileDragSource).toBeUndefined();
  } finally {
    host.environment.dispose();
  }
});

test("on a Mac a Ctrl-click on the icon is its context click alone, so the menu opens once", () => {
  const { host, win, pressIcon, rightClick, menus } = fixture();
  const was = shortcutPlatform();
  setShortcutPlatform("mac");
  try {
    windowSystem(win).setTitleIconProxy({ drag: { paths: () => [] }, menu: (p) => menus.push(p) });
    // A Mac reports a Ctrl-click as a press with Ctrl and a context menu.
    pressIcon(1, { ...plain, ctrl: true });
    rightClick({ titlebar: true, titleIcon: true });
    expect(menus).toHaveLength(1);
    // …and the press is no title click either.
    expect(windowSystem(win).commandPalette()).toBeNull();
    // ⌘-click is the Mac's own.
    pressIcon(1, { ...plain, meta: true });
    expect(menus).toHaveLength(2);
  } finally {
    setShortcutPlatform(was);
    host.environment.dispose();
  }
});
