// The Customize Toolbar sheet's body: adding from the well, removing into it,
// reordering along the copy, Reset, the keys, and the window's own form.

import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { ToolbarItem, type ToolbarEntry, type ToolbarLabels } from "../../toolbar-item.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { signal } from "../../../std/signal.ts";
import {
  ToolbarCustomizer,
  toolbarOffersOf,
  type ToolbarCustomizerChange,
  type ToolbarCustomizerModel,
  type ToolbarOffer,
} from "./toolbar-customizer.ts";
import { Box } from "./box.ts";
import { Window } from "./window.ts";

let release: () => void;
beforeEach(() => {
  release = bindTestStorage(new Map());
});
afterEach(() => {
  release();
});

const OFFERS: ToolbarOffer[] = [
  { id: "bold", label: "Bold", icon: "format-bold", group: "Format" },
  { id: "italic", label: "Italic", icon: "format-italic", group: "Format" },
  { id: "copy", label: "Copy", icon: "copy", group: "Edit" },
  { id: "search", label: "Search", icon: "search", group: "Items" },
];

function harness(initial: ToolbarEntry[] = ["bold", "separator", "copy"]) {
  const entries = signal<readonly ToolbarEntry[]>(initial);
  const labels = signal<ToolbarLabels>("icons");
  const changes: ToolbarCustomizerChange[] = [];
  const model: ToolbarCustomizerModel = {
    items: signal(OFFERS),
    entries,
    labels,
    defaults: { entries: ["bold", "copy"], labels: "icons" },
    onChange(change) {
      changes.push(change);
      if (change.entries) entries.set(change.entries.slice());
      if (change.labels) labels.set(change.labels);
    },
  };
  const renderer = new RecordingRenderer();
  const customizer = new ToolbarCustomizer(model);
  const mounted = widgetKernel(customizer).mount(renderer, "test");
  return { renderer, customizer, entries, labels, changes, mounted };
}

function key(
  renderer: RecordingRenderer,
  id: WidgetId,
  name: string,
  mods: { alt?: boolean } = {},
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    modifiers: { shift: false, ctrl: false, meta: false, alt: mods.alt ?? false },
    repeat: false,
    composing: false,
  });
}

// ── The keys ───────────────────────────────────────────────────────────────

test("Enter on a well item appends it to the toolbar", () => {
  const { renderer, customizer, entries } = harness();
  customizer.selectWell("italic");
  key(renderer, customizer.well.id, "Enter");
  expect(entries.get()).toEqual(["bold", "separator", "copy", "italic"]);
  // The new entry is the toolbar copy's selection, ready to be moved.
  expect(customizer.selectedBar()).toBe(3);
});

test("Enter on a spacer appends another; on a placed command it moves it to the end", () => {
  const { renderer, customizer, entries } = harness();
  customizer.selectWell("separator");
  key(renderer, customizer.well.id, "Enter");
  expect(entries.get()).toEqual(["bold", "separator", "copy", "separator"]);
  customizer.selectWell("bold");
  key(renderer, customizer.well.id, "Enter");
  expect(entries.get()).toEqual(["separator", "copy", "separator", "bold"]);
});

test("arrows walk the well in order", () => {
  const { renderer, customizer } = harness();
  key(renderer, customizer.well.id, "ArrowDown");
  expect(customizer.selectedWell()).toBe("bold");
  key(renderer, customizer.well.id, "ArrowDown");
  key(renderer, customizer.well.id, "ArrowDown");
  expect(customizer.selectedWell()).toBe("copy");
  key(renderer, customizer.well.id, "ArrowUp");
  expect(customizer.selectedWell()).toBe("italic");
});

test("Delete removes the selected toolbar entry", () => {
  const { renderer, customizer, entries } = harness();
  customizer.selectBar(1);
  key(renderer, customizer.bar.id, "Delete");
  expect(entries.get()).toEqual(["bold", "copy"]);
  // The selection stays on the place it left, now the next entry.
  expect(customizer.selectedBar()).toBe(1);
  key(renderer, customizer.bar.id, "Backspace");
  expect(entries.get()).toEqual(["bold"]);
  expect(customizer.selectedBar()).toBe(0);
  key(renderer, customizer.bar.id, "Delete");
  expect(entries.get()).toEqual([]);
  expect(customizer.selectedBar()).toBeNull();
});

test("Alt+arrows move the selected toolbar entry; plain arrows move the selection", () => {
  const { renderer, customizer, entries } = harness();
  customizer.selectBar(0);
  key(renderer, customizer.bar.id, "ArrowRight", { alt: true });
  expect(entries.get()).toEqual(["separator", "bold", "copy"]);
  expect(customizer.selectedBar()).toBe(1);
  key(renderer, customizer.bar.id, "ArrowRight", { alt: true });
  key(renderer, customizer.bar.id, "ArrowRight", { alt: true });
  expect(entries.get()).toEqual(["separator", "copy", "bold"]);
  expect(customizer.selectedBar()).toBe(2);
  key(renderer, customizer.bar.id, "ArrowLeft", { alt: true });
  expect(entries.get()).toEqual(["separator", "bold", "copy"]);
  // Without Alt nothing moves, only the selection.
  key(renderer, customizer.bar.id, "ArrowLeft");
  expect(customizer.selectedBar()).toBe(0);
  expect(entries.get()).toEqual(["separator", "bold", "copy"]);
});

// ── The operations a drop makes ────────────────────────────────────────────

test("an item adopted from the well goes in at the drop index", () => {
  const { customizer, entries } = harness();
  customizer.add("italic", 1);
  expect(entries.get()).toEqual(["bold", "italic", "separator", "copy"]);
  // Beyond the end clamps to the end.
  customizer.add("search", 99);
  expect(entries.get()).toEqual(["bold", "italic", "separator", "copy", "search"]);
  // A placed command dropped further along moves there (it ends up at 2).
  customizer.add("bold", 3);
  expect(entries.get()).toEqual(["italic", "separator", "bold", "copy", "search"]);
});

test("an entry adopted into the well leaves the toolbar", () => {
  const { customizer, entries } = harness();
  customizer.removeAt(2);
  expect(entries.get()).toEqual(["bold", "separator"]);
  customizer.removeAt(7);
  expect(entries.get()).toEqual(["bold", "separator"]);
});

// ── Drags, through the retained reorder route ──────────────────────────────

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end",
  point: { readonly x: number; readonly y: number },
): Extract<WidgetEvent, { type: "drag" }> {
  const start = { x: 5, y: 5 };
  return {
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: start.x,
    startY: start.y,
    clientX: point.x,
    clientY: point.y,
    deltaX: point.x - start.x,
    deltaY: point.y - start.y,
    stepX: point.x - start.x,
    stepY: point.y - start.y,
    bounds: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});
const measured = (r: Rect) => ({ type: "rect" as const, rect: r });

/** The chips of the well's group `n` (0 Format, 1 Edit, 2 Items, 3 Spacing). */
const wellChips = (customizer: ToolbarCustomizer, group: number) =>
  customizer.well.childNodes[group * 2 + 1].childNodes;

test("dragging a well item onto the toolbar copy adds it at the drop place", () => {
  const { renderer, customizer, entries } = harness();
  const italic = wellChips(customizer, 0)[1];
  renderer.emit(drag(italic.id, "start", { x: 5, y: 5 }));
  // The pointer lands on the trailing half of the copy's first chip (Bold).
  // Measured in order: the hosts (well, bar), then the bar's items.
  renderer.commandResults.push(
    measured(rect(0, 0, 300, 100)),
    measured(rect(0, 120, 300, 40)),
    measured(rect(0, 120, 40, 40)),
  );
  renderer.emit(drag(italic.id, "move", { x: 30, y: 140 }));
  renderer.commandResults.push(
    measured(rect(0, 0, 300, 100)),
    measured(rect(0, 120, 300, 40)),
    measured(rect(0, 120, 40, 40)),
  );
  renderer.emit(drag(italic.id, "end", { x: 30, y: 140 }));
  expect(entries.get()).toEqual(["bold", "italic", "separator", "copy"]);
});

test("dragging a toolbar entry onto the well removes it", () => {
  const { renderer, customizer, entries } = harness();
  const entry = customizer.bar.childNodes[2];
  renderer.emit(drag(entry.id, "start", { x: 5, y: 5 }));
  // Over the well, clear of its chips: the hosts, then each of the well's chips.
  const overWell = () =>
    renderer.commandResults.push(
      measured(rect(0, 0, 300, 100)),
      measured(rect(0, 120, 300, 40)),
      ...Array.from({ length: 7 }, () => measured(rect(0, 0, 10, 10))),
    );
  overWell();
  renderer.emit(drag(entry.id, "move", { x: 200, y: 90 }));
  renderer.commandResults.length = 0;
  overWell();
  renderer.emit(drag(entry.id, "end", { x: 200, y: 90 }));
  expect(entries.get()).toEqual(["bold", "separator"]);
});

test("dragging a toolbar entry along the copy reorders it", () => {
  const { renderer, customizer, entries } = harness();
  const copy = customizer.bar.childNodes[2];
  renderer.emit(drag(copy.id, "start", { x: 5, y: 5 }));
  // The pointer lands on the leading half of the copy's first chip (Bold).
  const overBold = () =>
    renderer.commandResults.push(
      measured(rect(0, 0, 300, 100)),
      measured(rect(0, 120, 300, 40)),
      measured(rect(0, 120, 40, 40)),
    );
  overBold();
  renderer.emit(drag(copy.id, "move", { x: 10, y: 140 }));
  renderer.commandResults.length = 0;
  overBold();
  renderer.emit(drag(copy.id, "end", { x: 10, y: 140 }));
  expect(entries.get()).toEqual(["copy", "bold", "separator"]);
  expect(customizer.selectedBar()).toBe(0);
});

// ── Reset, Show ────────────────────────────────────────────────────────────

test("Reset puts back the defaults and shows the toolbar", () => {
  const { customizer, entries, labels, changes } = harness(["italic"]);
  labels.set("icons-and-text");
  customizer.reset();
  expect(entries.get()).toEqual(["bold", "copy"]);
  expect(labels.get()).toBe("icons");
  expect(changes.at(-1)).toEqual({ entries: ["bold", "copy"], labels: "icons", hidden: false });
});

// ── The window's own form ──────────────────────────────────────────────────

function notes() {
  const win = new Window({ frame: { name: "customize" } });
  win.child(new Box());
  win.addCommand(new Command("bold", "Bold").icon("format-bold").group("Format"));
  win.addCommand(new Command("copy", "Copy").icon("copy").group("Edit"));
  win.addCommand(new Command("window.close", "Close").group("Window"));
  win.addCommand(new Command("window.command-palette", "Command Palette").group("Window"));
  win.addCommand(new Command("toolbar.show", "Hide Toolbar").group("Toolbar"));
  win.addCommand(new Command("untitled", ""));
  win.addToolbarItem(new ToolbarItem("search", "Search").icon("search"));
  win.toolbar(["bold", "separator", "copy"], { id: "main" });
  return win;
}

test("a window offers every command but the frame's and the Toolbar's, and its items", () => {
  const win = notes();
  expect(toolbarOffersOf(win).map((offer) => offer.id)).toEqual([
    "bold",
    "copy",
    "window.command-palette",
    "search",
  ]);
  expect(toolbarOffersOf(win).map((offer) => offer.group)).toEqual([
    "Format",
    "Edit",
    "Window",
    "Items",
  ]);
});

test("the window's sheet edits, resets and shows the window's own toolbar", () => {
  const renderer = new RecordingRenderer();
  const win = notes();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  const customizer = new ToolbarCustomizer(win);
  const body = widgetKernel(customizer).mount(new RecordingRenderer(), "sheet");
  customizer.add("search", 1);
  expect(win.toolbarEntries()).toEqual(["bold", "search", "separator", "copy"]);
  customizer.removeAt(0);
  expect(win.toolbarEntries()).toEqual(["search", "separator", "copy"]);
  win.setToolbarLabels("icons-and-text");
  win.setToolbarHidden(true);
  customizer.reset();
  expect(win.toolbarEntries()).toEqual(["bold", "separator", "copy"]);
  expect(win.toolbarLabels()).toBe("icons");
  expect(win.toolbarHidden()).toBe(false);
  body.dispose();
  mounted.dispose();
});

test("the Show: control fits Icons and Text on one line", async () => {
  const { RetainedScene } = await import("../../../platform/renderer/retained-scene.ts");
  const { SceneLayout } = await import("../../../platform/renderer/scene-layout.ts");
  const { widgetKernel } = await import("../widget-kernel-access.ts");
  const { customizer } = harness();
  customizer.w(480);
  // 7px a character at 14px, wrapping to a second line when narrower.
  const measureText = (text: string, style: { size?: unknown }, width?: number) => {
    const size = Number(style.size);
    const natural = (text.length * size) / 2;
    const lines =
      width !== undefined && width < natural ? Math.ceil(natural / Math.max(1, width)) : 1;
    return { width: Math.min(width ?? Infinity, natural), height: size * lines };
  };
  const scene = new RetainedScene(widgetKernel(customizer).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, {
      metrics: {
        viewportWidth: 1024,
        viewportHeight: 720,
        containingWidth: 1024,
        containingHeight: 720,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
      measureText,
    });
    const find = (text: string, id = scene.rootId): WidgetId | null => {
      const node = scene.get(id);
      if (node.state.content.text === text) return id;
      for (const child of node.children) {
        const found = find(text, child);
        if (found) return found;
      }
      return null;
    };
    const both = find("Icons and Text");
    const icons = find("Icons");
    expect(both).not.toBeNull();
    // The bar's segments share its width equally and take none of their
    // own: a browser sized a bar with no width of its own to 114px and
    // wrapped "Icons and Text". The bar has a set width that neither grows
    // nor shrinks…
    const bar = requiredFixtureValue(
      scene.get(
        requiredFixtureValue(
          both,
          "the Show: control fits Icons and Text on one line requires both",
        ),
      ).parent,
      "the Show: control fits Icons and Text on one line requires scene.get(both!).parent",
    );
    const declared = scene.get(bar).state.layout;
    expect(declared.width).toEqual({ unit: "px", value: 240 });
    expect(declared.shrink).toBe(0);
    // …and at the dialog's type size its half holds the label on one line,
    // as tall as the single-word segment beside it.
    expect(layout.get(bar).rect.width).toBe(240);
    expect(
      layout.get(
        requiredFixtureValue(
          both,
          "the Show: control fits Icons and Text on one line requires both",
        ),
      ).rect.height,
    ).toBe(
      layout.get(
        requiredFixtureValue(
          icons,
          "the Show: control fits Icons and Text on one line requires icons",
        ),
      ).rect.height,
    );
  } finally {
    layout.dispose();
    scene.dispose();
  }
});
