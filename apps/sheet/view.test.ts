import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildSheetView, type SheetViewOpts } from "./view.ts";
import { STRUCTURE_COMMANDS, structureShortcut } from "./structure.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "sheet-test", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "sheet-test");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"]): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 24, bottom: 22, width: 24, height: 22 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

function recordingOpts(calls: string[]): SheetViewOpts {
  return {
    onCmd: (cmd) => calls.push(`cmd:${cmd}`),
    onFmt: (fmt) => calls.push(`fmt:${fmt}`),
    onStructure: (axis, kind) => calls.push(`${kind}:${axis}`),
    onClipart: () => calls.push("clipart"),
    onFancyText: () => calls.push("fancytext"),
    onShareStatusClick: () => calls.push("share"),
  };
}

// The four insert/delete buttons shipped wired to `() => {}` (a port of a
// classic toolbar that never had handlers): they rendered, looked enabled,
// and did nothing. Every toolbar button must reach the app.
test("every Sheet toolbar button dispatches to the app", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildSheetView(recordingWindow(renderer), recordingOpts(calls));
  // The grid's own buttons (an image's Edit/Delete) are the Sheet widget's.
  const grid = new Set(descendants(view.sheet));
  const buttons = descendants(view.root).filter(
    (node) =>
      node.kind === "button" && typeof node.state.content.tooltip === "string" && !grid.has(node),
  );
  expect(buttons.length).toBeGreaterThan(10);
  for (const button of buttons) {
    const before = calls.length;
    renderer.emit(press(button.id));
    expect({ tooltip: button.state.content.tooltip, dispatched: calls.length > before }).toEqual({
      tooltip: button.state.content.tooltip,
      dispatched: true,
    });
  }
});

test("the insert/delete buttons ask for the matching row/column edit", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildSheetView(recordingWindow(renderer), recordingOpts(calls));
  const nodes = descendants(view.root);
  for (const command of STRUCTURE_COMMANDS) {
    const button = nodes.find((node) => node.state.content.tooltip === command.tooltip);
    expect(button).toBeDefined();
    renderer.emit(press(button!.id));
    expect(calls.at(-1)).toBe(`${command.kind}:${command.axis}`);
  }
});

test("the structure shortcuts map Ctrl/⌘+Alt+=/- (Shift = column)", () => {
  const key = (code: string, mods: { shift?: boolean; meta?: boolean; alt?: boolean } = {}) => ({
    code,
    ctrl: !mods.meta,
    meta: !!mods.meta,
    alt: mods.alt ?? true,
    shift: !!mods.shift,
  });
  expect(structureShortcut(key("Equal"))).toEqual(["row", "insert"]);
  expect(structureShortcut(key("Equal", { shift: true }))).toEqual(["col", "insert"]);
  expect(structureShortcut(key("Minus", { meta: true }))).toEqual(["row", "delete"]);
  expect(structureShortcut(key("Minus", { shift: true }))).toEqual(["col", "delete"]);
  expect(structureShortcut(key("Equal", { alt: false }))).toBeNull();
  expect(structureShortcut(key("KeyA"))).toBeNull();
});
