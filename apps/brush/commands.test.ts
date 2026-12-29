import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Input, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildBrushView, type BrushViewOpts } from "./view.ts";
import { TOOLS } from "./brush-model.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "brush-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "brush-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[] = [], over: Partial<BrushViewOpts> = {}): BrushViewOpts {
  return {
    onToolPick: (tool) => calls.push(`tool:${tool}`),
    onSizePick() {},
    onColorPick() {},
    onSwapColors() {},
    onClear: () => calls.push("clear"),
    onShare: () => calls.push("share"),
    canShare: true,
    onShareStatusClick() {},
    ...over,
  };
}

function press(renderer: RecordingRenderer, id: number, key: string, mods = {}, inText = false) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

const TOOL_CHORDS: Record<string, string> = {
  pencil: "p",
  brush: "b",
  eraser: "e",
  fill: "f",
  picker: "k",
  line: "l",
  rect: "r",
  ellipse: "o",
};

test("Brush declares its commands, a title list and an empty default toolbar", () => {
  const view = buildBrushView(recordingWindow(), opts());
  const win = view.handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const tool of TOOLS) expect(ids).toContain(`brush.tool-${tool.id}`);
  expect(ids).toContain("brush.clear");
  expect(ids).toContain("brush.share");
  expect(win.getTitleCommands()).toEqual(["brush.share"]);
  // A fresh Brush draws no toolbar strip.
  expect(win.toolbarEntries()).toEqual([]);
  expect(win.command("brush.clear")?.getLabel()).toBe("Clear Canvas");
  expect(win.command("brush.clear")?.getIcon()).toBe("trash");
  expect(win.command("brush.clear")?.getGroup()).toBe("Image");
  expect(win.command("brush.clear")?.getShortcuts()).toEqual(["delete", "backspace"]);
  expect(win.command("brush.share")?.getIcon()).toBe("handshake");
  expect(win.command("brush.share")?.getGroup()).toBe("Share");
  for (const tool of TOOLS) {
    const command = requiredFixtureValue(
      win.command(`brush.tool-${tool.id}`),
      "Brush declares its commands, a title list and an empty default toolbar requires win.command(`brush.tool-${tool.id}`)",
    );
    expect(command.getGroup()).toBe("Tools");
    expect(command.getIcon()).toBe(tool.icon);
    expect(command.getShortcuts()).toEqual([TOOL_CHORDS[tool.id]]);
  }
  view.dispose();
});

test("the titlebar menu row is gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
  expect(source).not.toContain("titleMenu");
});

test("the tool toggles follow the tool, whichever way it was picked", () => {
  const view = buildBrushView(recordingWindow(), opts());
  const win = view.handle.root;
  const checked = () =>
    TOOLS.filter((t) => win.command(`brush.tool-${t.id}`)?.isChecked()).map((t) => t.id);
  expect(checked()).toEqual(["pencil"]);
  view.handle.setActiveTool("fill");
  expect(checked()).toEqual(["fill"]);
  expect(win.command("brush.clear")?.isChecked()).toBeNull();
  view.dispose();
});

test("each tool command asks for its tool", () => {
  const calls: string[] = [];
  const view = buildBrushView(recordingWindow(), opts(calls));
  for (const tool of TOOLS) view.handle.root.command(`brush.tool-${tool.id}`)?.run();
  expect(calls).toEqual(TOOLS.map((t) => `tool:${t.id}`));
  view.dispose();
});

test("a plain letter picks its tool once, but not while typing", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const input = new Input();
  const window = recordingWindow(renderer);
  const view = buildBrushView(window, opts(calls));
  view.handle.root.child(input);
  for (const [tool, key] of Object.entries(TOOL_CHORDS)) {
    calls.length = 0;
    const response = press(renderer, view.handle.canvasHost.id, key);
    expect(calls).toEqual([`tool:${tool}`]);
    expect(response).toMatchObject({ type: "consume" });
  }
  // The same letter typed into a text field is text, not a tool.
  calls.length = 0;
  press(renderer, input.id, "p", {}, true);
  expect(calls).toEqual([]);
  view.dispose();
});

test("Delete and Backspace each clear the canvas once, but not while typing", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const input = new Input();
  const view = buildBrushView(recordingWindow(renderer), opts(calls));
  view.handle.root.child(input);
  press(renderer, view.handle.canvasHost.id, "Delete");
  expect(calls).toEqual(["clear"]);
  calls.length = 0;
  press(renderer, view.handle.canvasHost.id, "Backspace");
  expect(calls).toEqual(["clear"]);
  calls.length = 0;
  press(renderer, input.id, "Backspace", {}, true);
  expect(calls).toEqual([]);
  view.dispose();
});

test("a modified letter is no tool chord", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildBrushView(recordingWindow(renderer), opts(calls));
  press(renderer, view.handle.canvasHost.id, "p", { ctrl: true });
  expect(calls).toEqual([]);
  view.dispose();
});

test("the YoreLink command follows whether the board is shared", () => {
  const calls: string[] = [];
  const view = buildBrushView(recordingWindow(), opts(calls));
  const share = requiredFixtureValue(
    view.handle.root.command("brush.share"),
    'the YoreLink command follows whether the board is shared requires view.root.command("brush.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  share.run();
  expect(calls).toEqual(["share"]);
  view.handle.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.handle.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
  view.dispose();
});

test("Clear Canvas is off while the window is read-only", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildBrushView(recordingWindow(renderer), opts(calls));
  const clear = requiredFixtureValue(
    view.handle.root.command("brush.clear"),
    'Clear Canvas is off while the window is read-only requires view.root.command("brush.clear")',
  );
  expect(clear.isEnabled()).toBe(true);
  view.handle.setReadOnly(true);
  expect(clear.isEnabled()).toBe(false);
  expect(clear.run()).toBe(false);
  expect(calls).toEqual([]);
  view.handle.setReadOnly(false);
  expect(clear.isEnabled()).toBe(true);
  view.dispose();
});

test("a picture Brush could not open cannot be shared", () => {
  const calls: string[] = [];
  const view = buildBrushView(recordingWindow(), opts(calls));
  const share = requiredFixtureValue(view.handle.root.command("brush.share"), "the share command");
  view.handle.setReadOnly(true);
  expect(share.isEnabled()).toBe(false);
  expect(share.run()).toBe(false);
  expect(calls).toEqual([]);
  // A session under way can always be ended.
  view.handle.setSharing(true);
  expect(share.isEnabled()).toBe(true);
  view.dispose();
});

test("a joining peer's window has the same commands but no YoreLink one, and no doc.*", () => {
  const view = buildBrushView(recordingWindow(), opts([], { canShare: false }));
  const win = view.handle.root;
  expect(win.command("brush.share")).toBeNull();
  expect(win.commands().some((c) => c.id.startsWith("doc."))).toBe(false);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.command("brush.tool-pencil")).toBeDefined();
  view.dispose();
});

test("undo and redo are not Brush's: no key handler, no history key route", () => {
  const source = readFileSync(new URL("./brush-window.ts", import.meta.url), "utf8");
  expect(source).not.toContain("historyKeydown");
  expect(source).not.toContain("TOOL_KEYS");
  expect(source).not.toContain("win.onKey");
});
