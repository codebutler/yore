// The window's toolbar slot: drawn between the titlebar and the content only
// while it has something to show and the user has not hidden it; its
// arrangement, labels style and hidden flag saved per app and toolbar id.

import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { Command } from "../../commands.ts";
import { signal } from "../../../std/signal.ts";
import { ToolbarItem } from "../../toolbar-item.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../../platform/renderer/skia-renderer.ts";
import { windowFrameNode } from "../window-frame/frame-node.ts";
import { WindowTitleBar } from "../window-frame/title-bar.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Input } from "./input.ts";
import { Spacer } from "./spacer.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import { ToolbarSpace } from "./toolbar-space.ts";
import { Window, windowSystem } from "./window.ts";
import { WindowToolbar } from "./window-toolbar.ts";

let stored: Map<string, string>;
let release: () => void;
beforeEach(() => {
  stored = new Map();
  release = bindTestStorage(stored);
});
afterEach(() => {
  release();
});

/** The toolbar slot in the window's frame, or null when none is drawn (none
 *  in the frame, or hidden there while the window is rolled up). */
const slotOf = (win: Window): WindowToolbar | null => {
  const slot = windowFrameNode(win).childNodes.find((child) => child instanceof WindowToolbar);
  return slot && !slot.isHidden() ? slot : null;
};

/** The widgets the drawn toolbar shows, in order. */
const shown = (win: Window) => slotOf(win)?.bar()?.childNodes ?? [];

function press(renderer: RecordingRenderer, id: number, key: string) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    modifiers: { shift: false, ctrl: true, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
}

/** A primary click on a button, as shared button policy hears it. */
function click(renderer: RecordingRenderer, button: Button) {
  const pointer = (phase: "down" | "up") => ({
    type: "button-pointer" as const,
    id: button.id,
    operation: 1,
    phase,
    inside: true,
    sample: {
      pointerId: 1,
      pointerType: "mouse" as const,
      primary: true,
      button: 0,
      buttons: phase === "down" ? 1 : 0,
      clientX: 1,
      clientY: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    },
  });
  const inputs = renderer.mounts[0].inputs;
  inputs.button(pointer("down"));
  inputs.button(pointer("up"));
}

function notes(name = "toolbar") {
  const runs: string[] = [];
  const win = new Window({ frame: { name } });
  const field = new Input();
  win.child(field);
  const bold = new Command("bold", "Bold")
    .icon("format-bold")
    .shortcut("mod+b")
    .onRun(() => void runs.push("bold"));
  const copy = new Command("copy", "Copy").icon("copy").onRun(() => void runs.push("copy"));
  win.addCommand(bold).addCommand(copy);
  return { win, field, bold, copy, runs };
}

test("empty or hidden draws no strip; commands still run by key", () => {
  const renderer = new RecordingRenderer();
  const { win, field, runs } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  // No toolbar declared, and an empty one: no strip.
  expect(slotOf(win)).toBeNull();
  win.toolbar([], { id: "main" });
  expect(win.toolbarEntries()).toEqual([]);
  expect(slotOf(win)).toBeNull();
  // Only separators and spaces is nothing to show either.
  win.setToolbarEntries(["separator", "flexible-space"]);
  expect(slotOf(win)).toBeNull();
  // Names only commands the window does not have: dropped, so empty.
  win.setToolbarEntries(["gone", "also-gone"]);
  expect(win.toolbarEntries()).toEqual([]);
  expect(slotOf(win)).toBeNull();
  // Hidden: no strip, though it has entries.
  win.setToolbarEntries(null);
  win.toolbar(["bold"], { id: "main" });
  win.setToolbarHidden(true);
  expect(win.toolbarHidden()).toBe(true);
  expect(win.toolbarEntries()).toEqual(["bold"]);
  expect(slotOf(win)).toBeNull();
  press(renderer, field.id, "b");
  expect(runs).toEqual(["bold"]);
  win.setToolbarHidden(false);
  expect(slotOf(win)).not.toBeNull();
  mounted.dispose();
});

test("bindToolbarVisible hides the slot", () => {
  const renderer = new RecordingRenderer();
  const { win, field, runs } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold"], { id: "main" });
  expect(slotOf(win)).not.toBeNull();
  const visible = signal(false);
  win.bindToolbarVisible(visible);
  expect(slotOf(win)).toBeNull();
  // The user's own choice is untouched, and the commands keep their chords.
  expect(win.toolbarHidden()).toBe(false);
  press(renderer, field.id, "b");
  expect(runs).toEqual(["bold"]);
  visible.set(true);
  expect(slotOf(win)).not.toBeNull();
  mounted.dispose();
});

test("non-empty draws between titlebar and body", () => {
  const renderer = new RecordingRenderer();
  const { win, bold, runs } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  // A default naming a command not yet added shows once it is.
  win.toolbar(["bold", "separator", "paste", "space", "copy", "flexible-space"], { id: "main" });
  const frame = windowFrameNode(win);
  const kids = frame.childNodes;
  expect(kids[0]).toBeInstanceOf(WindowTitleBar);
  expect(kids[1]).toBeInstanceOf(WindowToolbar);
  expect(kids[2]).toBe(win);
  expect(win.toolbarEntries()).toEqual(["bold", "separator", "space", "copy", "flexible-space"]);
  const items = shown(win);
  expect(items).toHaveLength(5);
  expect((items[0] as Button).getIconName()).toBe("format-bold");
  expect(items[1]).toBeInstanceOf(ToolbarSeparator);
  // A space is a fixed gap, not a Spacer (which the toolbar's overflow
  // treats as flexible room and pins what follows it).
  expect(items[2]).toBeInstanceOf(ToolbarSpace);
  expect(items[2]).not.toBeInstanceOf(Spacer);
  expect((items[3] as Button).getIconName()).toBe("copy");
  expect(items[4]).toBeInstanceOf(Spacer);
  const boldButton = items[0] as Button;
  win.addCommand(new Command("paste", "Paste").icon("paste"));
  expect(win.toolbarEntries()).toEqual([
    "bold",
    "separator",
    "paste",
    "space",
    "copy",
    "flexible-space",
  ]);
  // The bold button is kept, not made again.
  expect(shown(win)[0]).toBe(boldButton);
  expect((shown(win)[2] as Button).getIconName()).toBe("paste");
  // A shown window's button runs its command.
  windowSystem(win).reveal(false);
  click(renderer, boldButton);
  expect(runs).toEqual(["bold"]);
  // Removing the command takes its button off.
  win.removeCommand(bold.id);
  expect(win.toolbarEntries()).toEqual(["separator", "paste", "space", "copy", "flexible-space"]);
  expect(boldButton.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("separators left at the ends or doubled by dropped ids are not drawn", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(
    [
      "separator",
      "gone",
      "separator",
      "bold",
      "separator",
      "gone",
      "separator",
      "copy",
      "separator",
    ],
    { id: "main" },
  );
  const kinds = () =>
    shown(win).map((w) =>
      w instanceof ToolbarSpace
        ? "_"
        : w instanceof ToolbarSeparator
          ? "|"
          : (w as Button).getIconName() || "?",
    );
  expect(kinds()).toEqual(["format-bold", "|", "copy"]);
  // Spaces stay where they are; only the separators that separate nothing go.
  win.setToolbarEntries(["bold", "separator", "space", "separator", "copy", "space", "separator"]);
  expect(kinds()).toEqual(["format-bold", "_", "|", "copy", "_"]);
  mounted.dispose();
});

test("an item's content is disposed when the item leaves", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  const first = new Input();
  const item = new ToolbarItem("search", "Search").content(first);
  win.addToolbarItem(item);
  win.toolbar(["bold", "search"], { id: "main" });
  // A new content replaces the old, which is disposed.
  const second = new Input();
  item.content(second);
  expect(first.lifecycle).toBe("disposed");
  expect(shown(win)[1]).toBe(second);
  // An item with the same id replaces the old item and its content.
  const third = new Input();
  win.addToolbarItem(new ToolbarItem("search", "Search").content(third));
  expect(second.lifecycle).toBe("disposed");
  expect(shown(win)[1]).toBe(third);
  // An item never placed goes with the window.
  const unplaced = new Input();
  win.addToolbarItem(new ToolbarItem("zoom", "Zoom").content(unplaced));
  mounted.dispose();
  win.dispose();
  expect(unplaced.lifecycle).toBe("disposed");
});

test("an item's content leaves with the view generation that offered it", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold", "search"], { id: "main" });
  const mark = win._contentGenerationMark();
  const field = new Input();
  win.addToolbarItem(new ToolbarItem("search", "Search").content(field));
  expect(shown(win)[1]).toBe(field);
  win._contentGenerationDisposed(mark);
  expect(win.toolbarItems()).toEqual([]);
  expect(field.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("an item shows its content and keeps it across arrangements", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  const field = new Input();
  win.addToolbarItem(new ToolbarItem("search", "Search").icon("search").content(field));
  win.toolbar(["bold", "search"], { id: "main" });
  expect(win.toolbarItems().map((item) => item.id)).toEqual(["search"]);
  expect(shown(win)[1]).toBe(field);
  win.setToolbarEntries(["bold"]);
  expect(field.lifecycle).not.toBe("disposed");
  win.setToolbarEntries(["search", "bold"]);
  expect(shown(win)[0]).toBe(field);
  mounted.dispose();
});

test("persists {entries,labels,hidden}; null resets", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold", "copy"], { id: "main" });
  // Configured after the view declared its toolbar: the app's key is read then.
  stored.set("yore-toolbar.notes.main", JSON.stringify({ entries: ["copy"] }));
  windowSystem(win).configure({ app: "notes" });
  expect(win.toolbarEntries()).toEqual(["copy"]);

  win.setToolbarEntries(["copy", "separator", "bold"]);
  expect(
    JSON.parse(
      requiredFixtureValue(
        stored.get("yore-toolbar.notes.main"),
        'persists {entries,labels,hidden}; null resets requires stored.get("yore-toolbar.notes.main")',
      ),
    ),
  ).toEqual({
    entries: ["copy", "separator", "bold"],
    labels: null,
    hidden: null,
  });
  win.setToolbarLabels("icons-and-text");
  win.setToolbarHidden(true);
  expect(
    JSON.parse(
      requiredFixtureValue(
        stored.get("yore-toolbar.notes.main"),
        'persists {entries,labels,hidden}; null resets requires stored.get("yore-toolbar.notes.main")',
      ),
    ),
  ).toEqual({
    entries: ["copy", "separator", "bold"],
    labels: "icons-and-text",
    hidden: true,
  });

  // Another window of the app opens as the user left it.
  const other = notes("toolbar-2").win;
  const otherMounted = widgetKernel(other).mount(renderer, "desktop");
  windowSystem(other).configure({ app: "notes" });
  other.toolbar(["bold", "copy"], { id: "main" });
  expect(other.toolbarEntries()).toEqual(["copy", "separator", "bold"]);
  expect(other.toolbarLabels()).toBe("icons-and-text");
  expect(other.toolbarHidden()).toBe(true);

  // null puts back the app's default, field by field.
  other.setToolbarEntries(null);
  other.setToolbarLabels(null);
  other.setToolbarHidden(null);
  expect(other.toolbarEntries()).toEqual(["bold", "copy"]);
  expect(other.toolbarLabels()).toBe("icons");
  expect(other.toolbarHidden()).toBe(false);
  expect(
    JSON.parse(
      requiredFixtureValue(
        stored.get("yore-toolbar.notes.main"),
        'persists {entries,labels,hidden}; null resets requires stored.get("yore-toolbar.notes.main")',
      ),
    ),
  ).toEqual({
    entries: null,
    labels: null,
    hidden: null,
  });

  // A window of no app saves under "system"; a malformed save is nothing saved.
  stored.set("yore-toolbar.system.main", "{oops");
  const loose = notes("toolbar-3").win.toolbar(["bold"], { id: "main", labels: "icons-and-text" });
  expect(loose.toolbarEntries()).toEqual(["bold"]);
  expect(loose.toolbarLabels()).toBe("icons-and-text");
  loose.setToolbarHidden(true);
  expect(
    JSON.parse(
      requiredFixtureValue(
        stored.get("yore-toolbar.system.main"),
        'persists {entries,labels,hidden}; null resets requires stored.get("yore-toolbar.system.main")',
      ),
    ),
  ).toMatchObject({ hidden: true });
  otherMounted.dispose();
  mounted.dispose();
});

test("icons-and-text uses iconLabel", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold", "copy"], { id: "main", labels: "icons-and-text" });
  const [bold] = shown(win) as Button[];
  expect(bold.getLook()).toBe("iconLabel");
  expect(bold.getText()).toBe("Bold");
  expect(bold.getIconName()).toBe("format-bold");
  win.setToolbarLabels("icons");
  const [plain] = shown(win) as Button[];
  expect(plain.getLook()).toBe("tool");
  expect(plain.getText()).toBe("");
  mounted.dispose();
});

test("a disabled command's button is disabled, not hidden", () => {
  const renderer = new RecordingRenderer();
  const { win, copy } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold", "copy"], { id: "main" });
  copy.enabled(false);
  const button = shown(win)[1] as Button;
  expect(win.toolbarEntries()).toEqual(["bold", "copy"]);
  expect(button.isEnabled()).toBe(false);
  expect(button.isHidden()).toBe(false);
  copy.enabled(true);
  expect(button.isEnabled()).toBe(true);
  mounted.dispose();
});

test("a window with no commands draws no strip", () => {
  const renderer = new RecordingRenderer();
  const win = new Window({ frame: { name: "bare" } });
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.addToolbarItem(new ToolbarItem("search", "Search").content(new Input()));
  win.toolbar(["search"], { id: "main" });
  expect(win.toolbarEntries()).toEqual(["search"]);
  expect(slotOf(win)).toBeNull();
  mounted.dispose();
});

test("a rolled-up window hides its strip", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold"], { id: "main" });
  expect(slotOf(win)).not.toBeNull();
  windowSystem(win).applyFrameState({ collapsed: true });
  expect(slotOf(win)).toBeNull();
  windowSystem(win).applyFrameState({ collapsed: false });
  expect(slotOf(win)).not.toBeNull();
  mounted.dispose();
});

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function skiaWindow() {
  const surface = requiredFixtureValue(
    kit.MakeSurface(400, 400),
    "sdk/gui/internal/widgets/window-toolbar.test.ts requires kit.MakeSurface(400, 400)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const win = new Window({ frame: { name: "skia-toolbar", width: 300, height: 200 } });
  const content = new Box().grow();
  win.child(content);
  win.addCommand(new Command("bold", "Bold").icon("format-bold"));
  const mounted = widgetKernel(win).mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 400,
        containingWidth: 400,
        containingHeight: 400,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  windowSystem(win).reveal(false);
  const tree = renderer.tree(windowSystem(win).frameId());
  const body = () => {
    tree.flush();
    return tree.layout.windowBodyViewport(win.id);
  };
  return {
    win,
    body,
    dispose(this: void) {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("contentWidth stays exact with a strip", () => {
  // Declared before the body is sized: the size measures the strip.
  const before = skiaWindow();
  before.win.toolbar(["bold"], { id: "main" });
  before.win.setBodySize(200, 100);
  expect(before.body().width).toBe(200);
  expect(before.body().height).toBe(100);
  before.dispose();

  // Shown after the body was sized (a view built after its window was
  // placed), and hidden again: the frame grows and shrinks around the strip,
  // the content keeps its size.
  const after = skiaWindow();
  after.win.setBodySize(200, 100);
  const frame = after.win.frame().height;
  after.win.toolbar(["bold"], { id: "main" });
  expect(after.body().width).toBe(200);
  expect(after.body().height).toBe(100);
  expect(after.win.frame().height).toBeGreaterThan(frame);
  const withStrip = after.win.frame().height;
  after.win.setToolbarHidden(true);
  expect(after.body().height).toBe(100);
  expect(after.win.frame().height).toBe(frame);
  after.win.setToolbarHidden(false);
  expect(after.body().height).toBe(100);
  expect(after.win.frame().height).toBe(withStrip);
  after.dispose();
});

test("a restored frame keeps its height across launches", () => {
  // Launch 1: the window system restores a saved frame, then the view
  // declares its toolbar. The frame stays as saved; the strip comes out of
  // the content.
  const first = skiaWindow();
  first.win.setGeometry({ height: 240 });
  first.win.toolbar(["bold"], { id: "main" });
  expect(first.win.frame().height).toBe(240);
  const saved = first.win.frame().height;
  const body = first.body().height;
  first.dispose();
  // Launch 2 restores what launch 1 saved: the same frame, the same content.
  const second = skiaWindow();
  second.win.setGeometry({ height: saved });
  second.win.toolbar(["bold"], { id: "main" });
  expect(second.win.frame().height).toBe(saved);
  expect(second.body().height).toBe(body);
  // The user hiding and showing it later keeps the content's size.
  second.win.setToolbarHidden(true);
  expect(second.body().height).toBe(body);
  second.win.setToolbarHidden(false);
  expect(second.body().height).toBe(body);
  expect(second.win.frame().height).toBe(saved);
  // Launch 3 opens with the toolbar hidden (saved as the user left it) and
  // the frame launch 2 saved then; showing it keeps the content's size, and
  // launch 4 restores the same frame again.
  second.win.setToolbarHidden(true);
  const hiddenFrame = second.win.frame().height;
  second.dispose();
  const third = skiaWindow();
  third.win.setGeometry({ height: hiddenFrame });
  third.win.toolbar(["bold"], { id: "main" });
  expect(third.win.frame().height).toBe(hiddenFrame);
  const hiddenBody = third.body().height;
  third.win.setToolbarHidden(false);
  expect(third.body().height).toBe(hiddenBody);
  const shownFrame = third.win.frame().height;
  third.dispose();
  const fourth = skiaWindow();
  fourth.win.setGeometry({ height: shownFrame });
  fourth.win.toolbar(["bold"], { id: "main" });
  expect(fourth.win.frame().height).toBe(shownFrame);
  expect(fourth.body().height).toBe(hiddenBody);
  fourth.dispose();
});

test("rolling a window up and down keeps its size and its strip", () => {
  const { win, body, dispose } = skiaWindow();
  win.toolbar(["bold"], { id: "main" });
  win.setBodySize(200, 100);
  const frame = win.frame().height;
  for (let cycle = 0; cycle < 2; cycle++) {
    windowSystem(win).applyFrameState({ collapsed: true });
    windowSystem(win).applyFrameState({ collapsed: false });
    expect(win.frame().height).toBe(frame);
    expect(body().height).toBe(100);
  }
  dispose();
});

test("a tiled window keeps its frame when the user hides or shows the strip", () => {
  const { win, body, dispose } = skiaWindow();
  win.toolbar(["bold"], { id: "main" });
  // Snapped to the left half: the window system sizes the frame to the tile.
  win.setGeometry({ left: 0, top: 0, width: 200, height: 300 });
  windowSystem(win).setTiled(true);
  const content = body().height;
  win.setToolbarHidden(true);
  expect(win.frame().height).toBe(300);
  expect(body().height).toBeGreaterThan(content);
  win.setToolbarHidden(false);
  expect(win.frame().height).toBe(300);
  expect(body().height).toBe(content);
  // Untiled, the user's change keeps the content's size again.
  windowSystem(win).setTiled(false);
  win.setToolbarHidden(true);
  expect(body().height).toBe(content);
  expect(win.frame().height).toBeLessThan(300);
  dispose();
});

test("a right-click on the strip is the window system's toolbar menu", () => {
  const renderer = new RecordingRenderer();
  const { win } = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  win.toolbar(["bold"], { id: "main" });
  const points: { x: number; y: number }[] = [];
  const stop = windowSystem(win).onToolbarMenu((point) => points.push({ x: point.x, y: point.y }));
  const slot = requiredFixtureValue(
    slotOf(win),
    "a right-click on the strip is the window system's toolbar menu requires slotOf(win)",
  );
  renderer.commandResults.push({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
  });
  const response = renderer.emit({
    type: "context-press",
    id: slot.id,
    clientX: 12,
    clientY: 30,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(points).toEqual([{ x: 12, y: 30 }]);
  expect(response).toEqual({ type: "consume" });
  stop();
  renderer.commandResults.push({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
  });
  renderer.emit({
    type: "context-press",
    id: slot.id,
    clientX: 1,
    clientY: 2,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(points).toHaveLength(1);
  mounted.dispose();
});
