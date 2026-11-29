import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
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
  const title = requiredFixtureValue(
    find(frame, "window-title"),
    'sdk/gui/internal/widgets/window-title-palette.test.ts requires find(frame, "window-title")',
  );
  host.environment.mount(win);
  const tree = host.renderer.mounts[0];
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
  // A plain title's chevron takes space only while shown.
  const chevronShown = () =>
    requiredFixtureValue(
      widgetKernel(title).snapshot().children.at(-1),
      "sdk/gui/internal/widgets/window-title-palette.test.ts requires widgetKernel(title).snapshot().children.at(-1)",
    ).state.layout.hidden === false;
  // The pointer going down on the title: an open palette hears it as outside
  // unless the title is its trigger.
  let presses = 0;
  const pointerDown = () =>
    tree.inputs.pointerDown({
      press: ++presses,
      clientX: 120,
      clientY: 20,
      targetWidgets: [title.id],
    });
  // The frame's intents, as the window system hears them.
  const frameIntents: string[] = [];
  windowSystem(win).onFrameEvent((event) => {
    if (event.type === "intent") frameIntents.push(event.intent.type);
  });
  return { host, win, title, press, hover, chevronShown, pointerDown, frameIntents };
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
    // It opens at once, with no delay.
    const palette = windowSystem(win).commandPalette();
    expect(palette).not.toBeNull();
    // Close is the window system's: it is behind the Window submenu.
    expect(
      requiredFixtureValue(
        palette,
        "pressing any window's title opens the palette anchored under it requires palette",
      )
        .entries()
        .map((entry) => entry.label),
    ).toEqual(["Window"]);
    // Hung just under the title.
    const top = widgetKernel(
      requiredFixtureValue(
        palette,
        "pressing any window's title opens the palette anchored under it requires palette",
      ),
    ).snapshot().state.layout.top;
    expect(top).toEqual({ unit: "px", value: titleBox.bottom + 2 });
  } finally {
    host.environment.dispose();
    offArea();
  }
});

test("the chevron shows on hover, including an inactive window, and always on touch", () => {
  const mouse = fixture({ coarse: false });
  try {
    // Not active, not hovered: hidden.
    expect(mouse.chevronShown()).toBe(false);
    expect(widgetKernel(mouse.title).snapshot().state.layout.margin?.right).toBe(0);
    mouse.hover("enter");
    expect(mouse.chevronShown()).toBe(true);
    // The newly inline arrow adds width to the pill but not its flex footprint.
    expect(widgetKernel(mouse.title).snapshot().state.layout.margin?.right).toBe(-16);
    mouse.hover("leave");
    expect(mouse.chevronShown()).toBe(false);
    expect(widgetKernel(mouse.title).snapshot().state.layout.margin?.right).toBe(0);
    // Activation alone must not reveal it.
    windowSystem(mouse.win).applyFrameState({ visible: true, active: true });
    expect(mouse.chevronShown()).toBe(false);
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

test("a document window's title has the chevron's slot only while it shows", () => {
  const { host, title, hover, chevronShown } = fixture({ frame: { document: true } });
  try {
    // At rest the title is as wide as its text: no blank slot after it.
    expect(chevronShown()).toBe(false);
    expect(widgetKernel(title).snapshot().state.layout.margin?.right).toBe(0);
    hover("enter");
    expect(chevronShown()).toBe(true);
    expect(widgetKernel(title).snapshot().state.layout.margin?.right).toBe(-16);
  } finally {
    host.environment.dispose();
  }
});

test("an open palette keeps the arrow visible after hover ends", () => {
  const { host, win, hover, chevronShown } = fixture();
  try {
    win.setVisibility(true).activate();
    hover("enter");
    windowSystem(win).openCommandPalette();
    hover("leave");
    expect(chevronShown()).toBe(true);
    windowSystem(win).closeCommandPalette();
    expect(chevronShown()).toBe(false);
    // The shortcut takes the same opening path as a title click.
    win.openCommandPalette();
    expect(chevronShown()).toBe(true);
    requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "an open palette keeps the arrow visible after hover ends requires windowSystem(win).commandPalette()",
    ).close();
    expect(chevronShown()).toBe(false);
  } finally {
    host.environment.dispose();
  }
});

test("a dialog's title is plain: no chevron, and a press opens nothing", () => {
  const { host, win, title, press } = fixture({ frame: { dialog: "alert" } });
  try {
    win.setVisibility(true).activate();
    const snapshot = widgetKernel(title).snapshot();
    expect(snapshot.state.content.documentTitle).toBeUndefined();
    expect(snapshot.children.map((child) => child.state.content.icon)).not.toContain(
      "chevron-down",
    );
    press(1);
    expect(windowSystem(win).commandPalette()).toBeNull();
  } finally {
    host.environment.dispose();
  }
});

test("a double-click closes the palette and leaves a plain window's frame alone", () => {
  const { host, win, press, frameIntents } = fixture();
  try {
    win.setVisibility(true).activate();
    press(1);
    const palette = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "a double-click closes the palette and leaves a plain window's frame alone requires windowSystem(win).commandPalette()",
    );
    expect(palette.lifecycle).toBe("mounted");
    press(2);
    expect(palette.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();
    // Neither a roll-up nor the bare titlebar's maximize.
    expect(frameIntents).not.toContain("collapse");
    expect(frameIntents).not.toContain("maximize");
  } finally {
    host.environment.dispose();
  }
});

test("a document window's double-click leaves its frame alone (it renames)", () => {
  const { host, win, press, frameIntents } = fixture({ frame: { document: true } });
  try {
    win.setVisibility(true).activate();
    press(1);
    press(2);
    expect(windowSystem(win).commandPalette()).toBeNull();
    expect(frameIntents).not.toContain("collapse");
    expect(frameIntents).not.toContain("maximize");
  } finally {
    host.environment.dispose();
  }
});

test("pressing the title while its palette is open closes it", () => {
  const { host, win, press, pointerDown } = fixture();
  try {
    win.setVisibility(true).activate();
    pointerDown();
    press(1);
    const palette = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "pressing the title while its palette is open closes it requires windowSystem(win).commandPalette()",
    );
    expect(palette.lifecycle).toBe("mounted");
    // The title is the palette's trigger: going down on it is not outside.
    pointerDown();
    expect(palette.lifecycle).toBe("mounted");
    press(1);
    expect(palette.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();
    // And the next click opens it again.
    pointerDown();
    press(1);
    expect(windowSystem(win).commandPalette()?.lifecycle).toBe("mounted");
  } finally {
    host.environment.dispose();
  }
});

test("a title press does nothing while a modal holds the window", () => {
  const { host, win, press, frameIntents } = fixture();
  try {
    win.setVisibility(true).activate();
    let modal = true;
    const unblock = windowSystem(win).blockTitlePress(() => modal);
    press(1);
    expect(windowSystem(win).commandPalette()).toBeNull();
    press(2);
    expect(frameIntents).not.toContain("collapse");
    modal = false;
    press(1);
    expect(windowSystem(win).commandPalette()).not.toBeNull();
    press(1);
    modal = true;
    unblock();
    press(1);
    expect(windowSystem(win).commandPalette()).not.toBeNull();
  } finally {
    host.environment.dispose();
  }
});

test("a palette-opening listener that throws or never settles cannot stop the palette", async () => {
  const { host, win, press } = fixture();
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    win.setVisibility(true).activate();
    const system = windowSystem(win);
    const heard: string[] = [];
    system.onPaletteOpening(() => {
      throw new Error("broken listener");
    });
    system.onPaletteOpening(() => Promise.reject(new Error("rejected listener")));
    system.onPaletteOpening(() => void heard.push("after"));
    press(1);
    // The title click still opens it, and the listener after the broken ones ran.
    expect(system.commandPalette()).not.toBeNull();
    expect(heard).toEqual(["after"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnings.map((args) => String(args[1]))).toEqual([
      "Error: broken listener",
      "Error: rejected listener",
    ]);
    // paletteList() waits for a listener only so long.
    system.onPaletteOpening(() => new Promise<void>(() => {}));
    const started = Date.now();
    const list = await system.paletteList();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(list.rows.length).toBeGreaterThan(0);
  } finally {
    console.warn = warn;
    host.environment.dispose();
  }
});
