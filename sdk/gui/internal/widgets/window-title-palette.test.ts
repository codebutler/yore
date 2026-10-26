import { expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { installDesktopArea } from "../../../platform/desktop-area.ts";
import { windowFrameNode } from "../window-frame/frame-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Window, windowSystem } from "./window.ts";

const box = { left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100 };
const titleBox = { left: 100, top: 10, right: 200, bottom: 30, width: 100, height: 20 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function find(node: WidgetNode, kind: string): WidgetNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.childNodes) {
    const found = find(child, kind);
    if (found) return found;
  }
}

function fixture(options: { coarse?: boolean; frame?: Record<string, unknown> } = {}) {
  const host = recordingEnvironment(800);
  if (options.coarse !== undefined) {
    const coarse = options.coarse;
    Object.assign(host.environment.services, {
      pointer: { read: () => null, coarse: () => coarse },
    });
  }
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: box } : command(tree, request);
  const win = new Window({ frame: { name: "Notes", ...options.frame } });
  win.addCommand(new Command("window.close", "Close").group("Window"));
  const frame = windowFrameNode(win);
  const title = find(frame, "window-title")!;
  host.environment.mount(win);
  const tree = host.renderer.mounts[0]!;
  const emit = (event: WidgetEvent) => host.renderer.emit(event, tree);
  const press = (clickCount: number) =>
    emit({
      type: "press",
      id: title.id,
      button: 0,
      clientX: 120,
      clientY: 20,
      clickCount,
      bounds: titleBox,
      modifiers,
    });
  const hover = (phase: "enter" | "leave") =>
    emit({
      type: "pointer",
      id: title.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 0,
      clientX: 120,
      clientY: 20,
      movementX: 0,
      movementY: 0,
      pressure: 0,
      bounds: titleBox,
      modifiers,
    });
  // The chevron is the title's last part; hidden keeps its space.
  const chevronShown = () =>
    widgetKernel(title).snapshot().children.at(-1)!.state.paint.visibility !== "hidden";
  return { host, win, title, press, hover, chevronShown };
}

test("pressing any window's title opens the palette anchored under it", () => {
  // A desktop with room under the title (another suite may leave its own).
  const offArea = installDesktopArea({
    workArea: () => ({ left: 0, top: 0, width: 800, height: 240 }),
    normalFrame: () => null,
  });
  const { host, win, press } = fixture();
  try {
    win.setVisibility(true).activate();
    expect(windowSystem(win).commandPalette()).toBeNull();
    press(1);
    // No legacy menu: it opens at once, with no delay.
    const palette = windowSystem(win).commandPalette();
    expect(palette).not.toBeNull();
    expect(palette!.entries().map((entry) => entry.label)).toEqual(["Close"]);
    // Hung just under the title.
    const top = widgetKernel(palette!).snapshot().state.layout.top;
    expect(top).toEqual({ unit: "px", value: titleBox.bottom + 2 });
  } finally {
    host.environment.dispose();
    offArea();
  }
});

test("the chevron shows on hover and on the active window, always on touch", () => {
  const mouse = fixture({ coarse: false });
  try {
    // Not active, not hovered: hidden.
    expect(mouse.chevronShown()).toBe(false);
    mouse.hover("enter");
    expect(mouse.chevronShown()).toBe(true);
    mouse.hover("leave");
    expect(mouse.chevronShown()).toBe(false);
    // The window system made it the active window.
    windowSystem(mouse.win).applyFrameState({ visible: true, active: true });
    expect(mouse.chevronShown()).toBe(true);
    windowSystem(mouse.win).applyFrameState({ active: false });
    expect(mouse.chevronShown()).toBe(false);
  } finally {
    mouse.host.environment.dispose();
  }
  const touch = fixture({ coarse: true });
  try {
    expect(touch.chevronShown()).toBe(true);
  } finally {
    touch.host.environment.dispose();
  }
});

test("a dialog's title is plain: no chevron, and a press opens nothing", () => {
  const { host, win, title, press } = fixture({ frame: { dialog: "alert" } });
  try {
    win.setVisibility(true).activate();
    const snapshot = widgetKernel(title).snapshot();
    expect(snapshot.state.content.documentTitle).toBeUndefined();
    expect(snapshot.children.map((child) => child.state.content.text)).not.toContain("▾");
    press(1);
    expect(windowSystem(win).commandPalette()).toBeNull();
  } finally {
    host.environment.dispose();
  }
});

test("a second press of a double-click closes the palette", () => {
  const { host, win, press } = fixture();
  try {
    win.setVisibility(true).activate();
    press(1);
    const palette = windowSystem(win).commandPalette()!;
    expect(palette.lifecycle).toBe("mounted");
    press(2);
    expect(palette.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();
  } finally {
    host.environment.dispose();
  }
});
