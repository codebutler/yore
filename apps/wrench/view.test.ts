import { afterEach, expect, test } from "bun:test";
import { createBreakpointStore } from "./debug-model.ts";
import type { RunPause } from "../../sdk/wren/runtime/runtime.ts";
import type { RecordingRenderer, WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { Box, type ToolPalette, Window, Button } from "../../sdk/gui/toolkit.ts";
import { Menu, menuOpening } from "../../sdk/gui/internal/menu-tree.ts";
import type { CodeHistory } from "./code-view.ts";
import { formAppProject } from "../../sdk/wren/runtime/project-model.ts";
import { codeTabId, createProjectStore } from "./project-store.ts";
import type { BoundPreview } from "../../sdk/wren/runtime/design-preview.ts";
import { buildWrenchView } from "./view.ts";
import { signal } from "../../sdk/std/signal.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { createTestsModel, rowId } from "./tests-model.ts";
import { testOutputEntries, testRowName, testCommandItems } from "./tests-view.ts";

let releaseStorage = () => {};
afterEach(() => releaseStorage());

function recordingWindow(target = "test-window"): { root: Window; renderer: RecordingRenderer } {
  // Mounted in a recording UI environment: the view's popups (right-click
  // menu) resolve their environment through the window.
  const { environment, renderer } = recordingEnvironment();
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = environment.mount(root);
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  windowSystem(root).selectInputLead(true);
  return { root, renderer };
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function texts(root: WidgetNode): string[] {
  return descendants(root)
    .map((node) => node.state.content.text)
    .filter((text): text is string => typeof text === "string");
}

/** Hidden itself or under a hidden ancestor below `root` (a toolbar's
 *  overflow holder, a debug button that only shows while running). */
function hiddenIn(node: WidgetNode, root: WidgetNode): boolean {
  for (let n: WidgetNode | null = node; n && n !== root; n = n.parent)
    if (n.state.layout.hidden) return true;
  return false;
}

type PreviewFn = Parameters<typeof buildWrenchView>[2]["previewBoundValues"];

/** A manual debounce clock: `fire()` runs the pending timers. */
function manualClock() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    set: (fn: () => void, _ms: number): unknown => {
      const id = next++;
      pending.set(id, fn);
      return id;
    },
    clear: (id: unknown) => void pending.delete(id as number),
    count: () => pending.size,
    fire() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

function setup(
  previewBoundValues: PreviewFn = async () => ({ values: new Map() }),
  previewTimers: ReturnType<typeof manualClock> = manualClock(),
) {
  const values = new Map<string, string>();
  releaseStorage();
  releaseStorage = bindTestStorage(values);
  const { root: window, renderer } = recordingWindow();
  const calls: string[] = [];
  const installed: CodeHistory[] = [];
  const runState = signal<"idle" | "starting" | "running" | "ended">("idle");
  const pause = signal<RunPause | null>(null);
  const appliedCode = signal<ReadonlyMap<string, string> | null>(null);
  const project = createProjectStore(formAppProject());
  const store = project.storeOf("f_1")!;
  const tests = createTestsModel();
  const view = buildWrenchView(window, project, {
    onRejected: (message) => calls.push(`rejected:${message}`),
    promptHandlerName: async () => null,
    pickPath: async () => null,
    onOptions: () => calls.push("options"),
    settings: signal(DEFAULT_SETTINGS),
    runState,
    appliedCode,
    onApplyCode: () => calls.push("apply"),
    onRun: (mode, targetId) =>
      calls.push(`${mode ? `run:${mode}` : "run"}${targetId ? `:${targetId}` : ""}`),
    onRunEntry: (id) => calls.push(`run-entry:${id}`),
    onEnd: () => calls.push("end"),
    onRestart: () => calls.push("restart"),
    onRunTests: () => calls.push("run-tests"),
    onStopTests: () => calls.push("stop-tests"),
    onAcceptSnapshot: (rowId, name) => calls.push(`accept-snapshot:${rowId}:${name}`),
    onRejectSnapshot: (rowId, name) => calls.push(`reject-snapshot:${rowId}:${name}`),
    onAcceptAllSnapshots: () => calls.push("accept-all-snapshots"),
    onDebugTest: (filter) =>
      calls.push(`debug-test:${filter.file}:${(filter.path ?? []).join("/")}`),
    tests,
    previewBoundValues,
    previewTimers,
    library: signal(null),
    watchLibraries: () => ({ resolved: signal(null), dispose: () => {} }),
    watchControlPacks: () => ({ packs: signal([]), dispose: () => {} }),
    onOpenLibrary: (path) => calls.push(`open-library:${path}`),
    onHelpClass: (className) => calls.push(`help:${className}`),
    onImmediate: (line) => calls.push(`immediate:${line}`),
    onWatchesChanged: () => calls.push("watches"),
    pickText: async () => null,
    projectTitle: signal("Untitled"),
    isPeer: false,
    onMakeApp: () => calls.push("make-app"),
    onRemove: (unit) => calls.push(`remove:${unit}`),
    historyPanel: () => new Box(),
    onWindowHistory: (history) => installed.push(history),
    onShareStatusClick: () => calls.push("share-status"),
    breakpoints: createBreakpointStore(),
    pause,
    debug: {
      resume: (action) => calls.push(`resume:${action}`),
      breakNow: () => {},
      runToCursor: () => {},
      setNextStatement: () => {},
      evaluate: async () => ({ ok: false, kind: "runtime", message: "not running" }),
      children: async () => [],
      breakpointsChanged: () => {},
    },
  });
  // The DesignSurface's capture layer is its fourth child (grid, items,
  // chrome, capture) — the same seam design-surface.test.ts drives.
  const capture = view.surface()!.childNodes[3]!;
  const size = () => store.formSize.get();
  const bounds = () => ({
    left: 0,
    top: 0,
    width: size().width,
    height: size().height,
    right: size().width,
    bottom: size().height,
  });
  function pointer(phase: "down" | "move" | "up", x: number, y: number, shift = false) {
    if (phase === "down") renderer.commandResults.push({ type: "rect", rect: bounds() });
    // The Artboard measures its three resize handles on every hover move to
    // decide whether to reveal them; answer "far away".
    if (phase === "move")
      for (let i = 0; i < 3; i++)
        renderer.commandResults.push({
          type: "rect",
          rect: { left: 5000, top: 5000, width: 7, height: 7, right: 5007, bottom: 5007 },
        });
    renderer.emit({
      type: "pointer",
      id: capture.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds: bounds(),
      modifiers: { ctrl: false, meta: false, shift, alt: false },
    });
  }
  function key(
    key: string,
    mods: Partial<{ meta: boolean; inText: boolean; shift: boolean }> = {},
  ) {
    return renderer.mounts[0]!.inputs.key({
      kind: "down",
      key,
      code: key,
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: mods.shift ?? false,
      alt: false,
      ctrl: false,
      meta: mods.meta ?? false,
      inText: mods.inText ?? false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  }
  const wrappers = () => view.surface()!.childNodes[1]!.childNodes;
  return {
    renderer,
    project,
    store,
    view,
    calls,
    pointer,
    key,
    wrappers,
    runState,
    appliedCode,
    pause,
    installed,
    tests,
    clock: previewTimers,
  };
}

function enterText(renderer: RecordingRenderer, id: string): void {
  renderer.emit({
    type: "key",
    id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    inText: true,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
}

function commitText(renderer: RecordingRenderer, id: string, value: string): void {
  renderer.emit({ type: "focus", id, focused: true });
  renderer.emit({ type: "input", id, value });
  enterText(renderer, id);
  renderer.emit({ type: "focus", id, focused: false });
}

test("the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout", () => {
  const s = setup();
  expect(s.renderer.mounts).toHaveLength(1);
  const all = texts(s.view.root);
  // No menubar. The main toolbar holds only project-wide commands: Start,
  // End, Project Preferences and Make App, then search at the end.
  // Panels▾ ends the status bar, as in every dock app.
  const main = descendants(s.view.root).find(
    (n) => n.state.semantics.role === "toolbar" && n.state.semantics.label === "Standard",
  )!;
  const shown = (bar: WidgetNode) =>
    descendants(bar)
      .filter((n) => n.kind === "button" && !hiddenIn(n, bar))
      .map((n) => n.state.semantics.label ?? n.state.content.text);
  expect(shown(main)).toEqual(["Start", "End", "Project Preferences", "Make App"]);
  expect(main.childNodes.slice(0, 4).map((node) => node.state.semantics.label)).toEqual([
    "Start",
    "End",
    "Run target",
    "Project Preferences",
  ]);
  // The search field is the toolbar's last child: pinned past the Spacer.
  const field = main.childNodes.find((n) =>
    descendants(n).some((d) => d.state.semantics.label === "Search  (> for commands)"),
  );
  expect(field).toBeDefined();
  const status = descendants(s.view.root).find((n) => n instanceof StatusBar)!;
  const statusButtons = descendants(status).filter((n) => n.kind === "button");
  expect(statusButtons.at(-1)?.state.semantics.label).toBe("Panels");
  expect(statusButtons.at(-1)?.state.semantics.hasPopup).toBe("menu");
  const tips = descendants(s.view.root)
    .filter((n) => n.kind === "button")
    .map((n) => n.state.content.tooltip)
    .filter(Boolean);
  for (const tip of ["Undo", "Redo", "History", "Cut", "Copy", "Paste", "Print…", "Options"])
    expect(tips.some((t) => t === tip || t!.startsWith(`${tip} (`))).toBe(false);
  // The Design tab carries its own toolbar: commands without a standard key.
  const designer = descendants(s.view.root).find(
    (n) => n.state.semantics.role === "toolbar" && n.state.semantics.label === "Designer",
  )!;
  expect(shown(designer)).toEqual([
    "Tab Order",
    "Show Bindings",
    "View Code",
    "Order",
    "Align",
    "Make Same Size",
    "Spacing",
    "Center in Form",
    "Lock Controls",
    "Layout: Desktop",
    "Preview: Desktop",
    "State: Normal",
  ]);
  // Menu buttons say so; the renderer draws their caret.
  const popup = (bar: WidgetNode) =>
    descendants(bar)
      .filter((n) => n.state.semantics.hasPopup === "menu" && !hiddenIn(n, bar))
      .map((n) => n.state.semantics.label ?? n.state.content.text);
  expect(popup(main)).toEqual([]);
  expect(popup(designer)).toEqual([
    "Order",
    "Align",
    "Make Same Size",
    "Spacing",
    "Center in Form",
    "Layout: Desktop",
    "Preview: Desktop",
    "State: Normal",
  ]);
  // No menubar: no labeled tool button with a menu and no dropdown caret.
  expect(
    descendants(s.view.root).some(
      (n) =>
        n instanceof Button &&
        n.getLook() === "tool" &&
        n.getMenu() !== null &&
        n.getText() !== "" &&
        n.state.paint.menuCaret === undefined,
    ),
  ).toBe(false);
  // The Toolbox is the shared ToolPalette: icon cells named for each tool.
  const palette = descendants(s.view.root).find(
    (n) => n.state.semantics.label === "Toolbox" && n.state.semantics.role === "toolbar",
  );
  expect(palette?.state.semantics.role).toBe("toolbar");
  // Only tool cells inside: the Icons / List choice lives in the panel's ⋯
  // menu, ahead of the standard rows.
  const cells = descendants(palette!).filter((n) => n.state.semantics.role === "button");
  expect(
    rowsOf((palette as ToolPalette<string>).viewMenu())
      .slice(0, 2)
      .map((item) => [item.getText(), item.getIndicator()]),
  ).toEqual([
    ["Icons", "radio"],
    ["List", "radio"],
  ]);
  expect(cells.map((n) => n.state.semantics.label)).toEqual(
    expect.arrayContaining(["Pointer", "Text", "Button"]),
  );
  expect(cells[0]!.state.semantics.pressed).toBe(true);
  expect(all).toContain("Toolbox");
  expect(all).toContain("Form1 [Design]");
  expect(all).toContain("Form1 — 480 × 320");
  const surface = s.view.surface()!;
  expect(surface.state.layout.width).toEqual({ unit: "px", value: 480 });
  expect(surface.state.layout.height).toEqual({ unit: "px", value: 320 });
  s.view.dispose();
});

test("click-to-place and draw-to-size land in the model as real retained control widgets", () => {
  const s = setup();
  s.store.armCreate("Button");
  expect(texts(s.view.root)).toContain("Click or drag on the form to place a Button");
  s.pointer("down", 43, 61);
  s.pointer("up", 43, 61);
  const [button] = s.store.doc.get().controls;
  expect(button).toMatchObject({ name: "button1", x: 40, y: 60, width: 100, height: 30 });
  expect(s.store.tool.get()).toEqual({ kind: "pointer" });
  expect(s.store.selection.get()).toEqual([button!.id]);
  expect(texts(s.view.root)).toContain("button1 — 40, 60 × 100 × 30");
  // The wrapper hosts a real Button widget carrying the caption.
  expect(s.wrappers()).toHaveLength(1);
  const buttonNode = descendants(s.wrappers()[0]!).find((n) => n.kind === "button");
  expect(buttonNode?.state.content.text).toBe("button1");
  expect(s.wrappers()[0]!.state.semantics.inert).toBe(true);

  s.store.armCreate("Text");
  s.pointer("down", 200, 100);
  s.pointer("move", 290, 150);
  s.pointer("up", 290, 150);
  const label = s.store.doc.get().controls[1];
  expect(label).toMatchObject({ name: "text1", x: 200, y: 100, width: 90, height: 50 });
  expect(s.wrappers()).toHaveLength(2);
  s.view.dispose();
});

test("move, resize, and the form's Artboard handle commit one change each and keep the widget alive", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const wrapper = s.wrappers()[0]!;
  const id = s.store.doc.get().controls[0]!.id;

  s.pointer("down", 80, 75);
  s.pointer("move", 102, 98);
  s.pointer("up", 102, 98);
  expect(s.store.doc.get().controls[0]).toMatchObject({ x: 60, y: 80 });
  expect(s.wrappers()[0]).toBe(wrapper);
  expect(wrapper.state.layout.left).toEqual({ unit: "px", value: 60 });

  // South-east handle of the (single) selection: 60,80 100×30 → corner 160,110.
  expect(s.store.selection.get()).toEqual([id]);
  s.pointer("down", 160, 110);
  s.pointer("move", 202, 133);
  s.pointer("up", 202, 133);
  expect(s.store.doc.get().controls[0]).toMatchObject({ x: 60, y: 80, width: 140, height: 50 });
  expect(s.wrappers()[0]).toBe(wrapper);
  expect(wrapper.state.layout.width).toEqual({ unit: "px", value: 140 });

  // The Artboard's corner handle resizes the form: live while dragging, one
  // undo step on release.
  const corner = descendants(s.view.root).find((n) => n.state.content.tooltip === "Resize")!;
  const handle = (phase: "down" | "move" | "up", x: number, y: number) =>
    s.renderer.emit({
      type: "pointer",
      id: corner.id,
      phase,
      pointerId: 2,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds: { left: x, top: y, width: 7, height: 7, right: x + 7, bottom: y + 7 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  handle("down", 480, 320);
  handle("move", 533, 389);
  expect(s.view.surface()!.state.layout.width).toEqual({ unit: "px", value: 530 });
  expect(s.store.formSize.get()).toEqual({ width: 480, height: 320 });
  handle("up", 533, 389);
  expect(s.store.formSize.get()).toEqual({ width: 530, height: 390 });
  s.store.history.undo();
  expect(s.store.formSize.get()).toEqual({ width: 480, height: 320 });
  s.store.history.redo();
  expect(s.view.surface()!.state.layout.width).toEqual({ unit: "px", value: 530 });
  s.store.selection.set([]);
  expect(texts(s.view.root)).toContain("Form1 — 530 × 390");
  s.view.dispose();
});

test("keymap: Delete removes the selection, mod+A selects all, Escape returns to the pointer, typing wins", () => {
  const s = setup();
  s.store.armCreate("Text");
  s.pointer("down", 20, 20);
  s.pointer("up", 20, 20);
  s.store.armCreate("Text");
  s.pointer("down", 20, 80);
  s.pointer("up", 20, 80);
  expect(s.store.doc.get().controls).toHaveLength(2);
  s.store.selection.set([]);
  expect(s.key("a", { meta: true }).handled).toBe(true);
  expect(s.store.selected.get()).toHaveLength(2);
  expect(s.key("Delete", { inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls).toHaveLength(2);
  expect(s.key("Delete").handled).toBe(true);
  expect(s.store.doc.get().controls).toHaveLength(0);
  expect(s.wrappers()).toHaveLength(0);
  s.store.armCreate("Button");
  expect(s.key("Escape").handled).toBe(true);
  expect(s.store.tool.get()).toEqual({ kind: "pointer" });
  s.view.dispose();
});

test("dispose empties the window and leaves the frame mounted", () => {
  const s = setup();
  s.view.dispose();
  expect(s.view.root.lifecycle).toBe("mounted");
  expect(s.view.root.childNodes).toHaveLength(0);
});

// ── F2: Properties panel, grid edits → history, type-to-edit, key gating ──

import { Input, Select, StatusBar, TextArea } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function gridEditor(s: ReturnType<typeof setup>, label: string): WidgetNode | undefined {
  const row = descendants(s.view.grid).find(
    (n) => n.state.semantics.role === "row" && n.state.semantics.label === label,
  );
  if (!row) return undefined;
  return descendants(row).find(
    (n) => n instanceof Input || n instanceof TextArea || n instanceof Select,
  );
}

test("the Properties panel shows the form's rows, then a selected control's, with the description strip", () => {
  const s = setup();
  const all = texts(s.view.root);
  expect(all).toContain("Properties");
  // No view toggle: one flush alphabetical list, no bands.
  expect(all).not.toContain("Alphabetic");
  expect(all).not.toContain("Categorized");
  expect(all).not.toContain("Appearance");
  for (const label of [
    "(Name)",
    "Title",
    "Resizable",
    "Titlebar",
    "Closable",
    "StartUpPosition",
    "Background",
    "Width",
    "Height",
  ])
    expect(all).toContain(label);
  expect(
    descendants(s.view.root).some((n) => n instanceof Select && (n as Select).getValue() === ""),
  ).toBe(true);
  expect((gridEditor(s, "Width") as Input).getValue()).toBe("480");

  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const after = texts(s.view.root);
  for (const label of ["(Name)", "Text", "Enabled", "Left", "Top", "Foreground", "Font", "Tooltip"])
    expect(after).toContain(label);
  expect((gridEditor(s, "(Name)") as Input).getValue()).toBe("button1");
  expect((gridEditor(s, "Left") as Input).getValue()).toBe("40");
  expect(after).toContain("button1  Button");

  // Selecting a row shows its description; the key sticks across objects.
  s.store.propertyKey.set("text");
  expect(texts(s.view.root)).toContain(
    "Sets the button's caption. An `&` before a letter or digit makes it the access key: `&Save` shows Save with the S underlined, and Alt+S presses the button. `&&` is an ampersand. In the `icon` look the caption is the tooltip and accessible name; in `iconLabel` it is the label under the glyph (and the tooltip).",
  );
  s.store.selection.set([]);
  expect(s.store.propertyKey.get()).toBe("text");
  expect(texts(s.view.root)).toContain(
    "The text in the form's title bar at run time (`this.title` in code).",
  );
  s.view.dispose();
});

test("a grid edit previews live, commits one undo step, and a bad name is rejected", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const caption = gridEditor(s, "Text")!;
  s.renderer.emit({ type: "focus", id: caption.id, focused: true });
  s.renderer.emit({ type: "input", id: caption.id, value: "G" });
  s.renderer.emit({ type: "input", id: caption.id, value: "Go" });
  // The retained Button under the design surface follows the preview.
  const button = descendants(s.wrappers()[0]!).find((n) => n.kind === "button");
  expect(button?.state.content.text).toBe("Go");
  expect(s.store.history.canUndo()).toBe(true); // the create
  enterText(s.renderer, caption.id);
  s.renderer.emit({ type: "focus", id: caption.id, focused: false });
  expect(s.store.doc.get().controls[0]?.props.text).toBe("Go");
  s.store.history.undo();
  expect(s.store.doc.get().controls[0]?.props.text).toBe("button1");
  expect(button?.state.content.text).toBe("button1");
  s.store.history.undo();
  expect(s.store.doc.get().controls).toHaveLength(0);
  expect(s.store.history.undo()).toBe(false);

  s.store.history.redo();
  s.store.selection.set([s.store.doc.get().controls[0]!.id]);
  const name = gridEditor(s, "(Name)")!;
  commitText(s.renderer, name.id, "bad name");
  expect(s.store.doc.get().controls[0]?.name).toBe("button1");
  expect((name as Input).getValue()).toBe("button1");
  expect(s.calls).toEqual([
    "rejected:Control and menu item names start with a lowercase letter and use only letters, digits, and underscores (not ending in one).",
  ]);
  s.view.dispose();
});

test("type-to-edit starts Caption; further input commits without reaching the designer", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  expect(s.key("G").handled).toBe(true);
  expect(s.store.propertyKey.get()).toBe("text");
  expect((gridEditor(s, "Text") as Input).getValue()).toBe("G");
  expect(s.store.doc.get().controls[0]?.props.text).toBe("G"); // previewed
  // With focus in a text field nothing reaches the designer.
  expect(s.key("Delete", { inText: true }).handled).toBe(false);
  expect(s.key("a", { meta: true, inText: true }).handled).toBe(false);
  expect(s.key("z", { meta: true, inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls).toHaveLength(1);
  // Continue the edit, then use the designer's undo chord.
  const caption = gridEditor(s, "Text")!;
  s.renderer.emit({ type: "focus", id: caption.id, focused: true });
  s.renderer.emit({ type: "input", id: caption.id, value: "Go" });
  enterText(s.renderer, caption.id);
  s.renderer.emit({ type: "focus", id: caption.id, focused: false });
  expect(s.key("z", { meta: true }).handled).toBe(true);
  expect(s.store.doc.get().controls[0]?.props.text).toBe("button1");
  s.view.dispose();
});

function pressOf(s: ReturnType<typeof setup>) {
  const button = (label: string) =>
    descendants(s.view.root).find((n) => n.kind === "button" && n.state.semantics.label === label)!;
  const press = (label: string) =>
    s.renderer.emit({
      type: "press",
      id: button(label).id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  return { button, press };
}
const labels = (items: readonly Menu[]) =>
  items.map((item) => (item.isSeparator() ? "—" : item.getText()));
/** A menu's items as it opens (a live menu fills itself), or fresh items. */
const rowsOf = (menu: Menu | readonly Menu[]): Menu[] => {
  const m = menu instanceof Menu ? menu : new Menu().replaceItems(menu);
  menuOpening(m);
  return m.items().filter((item) => item.isVisible());
};

test("Panels▾ lists every panel, checked while it is open", () => {
  const s = setup();
  const rows = () => rowsOf(s.view.dock.viewMenuItems());
  const properties = () => rows().find((row) => row.getText() === "Properties")!;
  expect(labels(rows())).toEqual(
    expect.arrayContaining(["Project", "Toolbox", "Outline", "Properties", "Menu Editor"]),
  );
  expect(properties().getIndicator()).toBe("check");
  expect(properties().isChecked()).toBe(true);
  properties().click();
  expect(s.view.dock.isPanelVisible("properties")).toBe(false);
  expect(properties().isChecked()).toBe(false);
  s.view.dispose();
});

test("the designer's menus: right-click has the clipboard, Order and Format; the toolbar groups Format", async () => {
  const s = setup();
  const { button, press } = pressOf(s);
  for (const x of [20, 150]) {
    s.store.armCreate("Button");
    s.pointer("down", x, 20 + x / 10);
    s.pointer("up", x, 20 + x / 10);
  }
  const ids = s.store.doc.get().controls.map((c) => c.id);
  s.store.selection.set([ids[1]!, ids[0]!]);
  // Align▾ is a menu of the Align rows, enabled as the Format menu's are.
  const rows = rowsOf((button("Align") as Button).getMenu()!);
  expect(rows[0]!.getText()).toBe("Lefts");
  expect(rows[0]!.isEnabled()).toBe(true);
  rows[0]!.click();
  expect(s.store.doc.get().controls.map((c) => c.x)).toEqual([150, 150]);
  press("Lock Controls");
  expect(button("Lock Controls").state.semantics.pressed).toBe(true);
  press("Lock Controls");
  // The Edit rows (right-click and the document menu) carry their keys.
  const edit = s.view.editMenuItems();
  expect(labels(edit)).toEqual([
    "Cut",
    "Copy",
    "Paste",
    "Duplicate",
    "Delete",
    "Select All",
    "—",
    "Order",
  ]);
  expect([edit[1]!.getShortcutHint(), edit[1]!.isEnabled()]).toEqual(["Ctrl+C", true]);
  edit[1]!.click();
  s.view.editMenuItems()[2]!.click();
  expect(s.store.doc.get().controls).toHaveLength(4);
  s.store.selection.set([ids[0]!]);
  expect(s.key("ArrowRight").handled).toBe(true);
  expect(s.store.doc.get().controls[0]!.x).toBe(160);
  expect(s.key("ArrowRight", { inText: true }).handled).toBe(false);
  expect(labels(s.view.formatMenuItems())).toEqual([
    "Align",
    "Make Same Size",
    "Horizontal Spacing",
    "Vertical Spacing",
    "Center in Form",
    "—",
    "Lock Controls",
  ]);
  expect(labels(s.view.viewMenuItems()).slice(0, 3)).toEqual(["Code", "Object", "Tab Order"]);
  s.view.dispose();
});

/** The Designer toolbar's State picker, found by its text. */
function stateButton(s: ReturnType<typeof setup>, text: string): Button {
  const found = descendants(s.view.root).find(
    (n): n is Button => n instanceof Button && n.getText() === text,
  );
  if (!found) throw new Error(`no "${text}" button`);
  return found;
}

test("the State picker previews a state on the selected controls' design widgets", () => {
  const s = setup();
  for (const x of [20, 150]) {
    s.store.armCreate("Button");
    s.pointer("down", x, 20 + x / 10);
    s.pointer("up", x, 20 + x / 10);
  }
  const [a, b] = s.store.doc.get().controls.map((c) => c.id);
  const widgetOf = (index: number) =>
    descendants(s.wrappers()[index]!).find((n) => n.kind === "button")!;
  const previews = () => [0, 1].map((i) => widgetOf(i).state.paint.previewState);
  s.store.selection.set([a!]);
  expect(previews()).toEqual([undefined, undefined]);
  // The picker lists the five states, Normal checked.
  const rows = rowsOf(stateButton(s, "State: Normal").getMenu()!);
  expect(rows.map((row) => row.getText())).toEqual([
    "Normal",
    "Hover",
    "Pressed",
    "Selected",
    "Focused",
  ]);
  expect(rows.map((row) => row.isChecked())).toEqual([true, false, false, false, false]);
  // Selected: the selected control shows it, the other stays as it is.
  rows[3]!.click();
  expect(previews()).toEqual(["selected", undefined]);
  expect(stateButton(s, "State: Selected")).toBeDefined();
  // The flag follows the selection.
  s.store.selection.set([b!]);
  expect(previews()).toEqual([undefined, "selected"]);
  s.store.selection.set([a!, b!]);
  expect(previews()).toEqual(["selected", "selected"]);
  // Normal puts every widget back.
  rowsOf(stateButton(s, "State: Selected").getMenu()!)[0]!.click();
  expect(previews()).toEqual([undefined, undefined]);
  s.view.dispose();
});

test("a control's stored state look reaches its design widget; editing a state row picks that state", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const widget = () => descendants(s.wrappers()[0]!).find((n) => n.kind === "button")!;
  expect(widget().state.paint.states?.selected).toBeUndefined();
  expect(s.store.setStateLook("selected", true)).toBeNull();
  s.store.editProperty({ key: "state:selected:opacity", value: 0.5, phase: "commit" });
  expect(widget().state.paint.states?.selected).toMatchObject({ opacity: 0.5 });
  // Taking the look away puts the widget's own states back.
  expect(s.store.setStateLook("selected", false)).toBeNull();
  expect(widget().state.paint.states?.selected).toBeUndefined();
  // Editing a Hover row in Properties switches the picker to Hover.
  expect(s.store.setStateLook("hover", true)).toBeNull();
  s.view.grid.valueEdited("state:hover:background", "accent@0.28");
  expect(stateButton(s, "State: Hover")).toBeDefined();
  expect(widget().state.paint.previewState).toBe("hover");
  expect(widget().state.paint.states?.hover?.background).toBeDefined();
  // A different form's design tab starts at Normal again.
  s.project.openDesign(s.project.addForm());
  expect(stateButton(s, "State: Normal")).toBeDefined();
  s.view.dispose();
});

test("document undo follows the Code tab instead of the form history", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 20, 30);
  s.pointer("up", 20, 30);
  expect(s.store.doc.get().controls).toHaveLength(1);
  // The form's own history (behind the rename engine's linked-step wrapper).
  expect(s.view.history.get().timeline()).toEqual(s.store.history.timeline());
  expect(
    s.view.history
      .get()
      .timeline()
      .steps.map((step) => step.label),
  ).toEqual(["Add button1"]);
  expect(s.view.history.get().canUndo()).toBe(true);
  s.view.history.get().undo();
  expect(s.store.doc.get().controls).toHaveLength(0);
  s.view.history.get().redo();
  expect(s.store.doc.get().controls).toHaveLength(1);

  s.key("F7");
  // The window's history followed the tab (setWindowHistory gets the swap).
  expect(s.installed.at(-1)).not.toBe(s.store.history);
  s.renderer.commandResults.push({
    type: "code-editor",
    result: { type: "boolean", value: true },
  });
  expect(s.view.history.get().canUndo()).toBe(true);
  s.view.history.get().undo();
  expect(s.store.doc.get().controls).toHaveLength(1);
  expect(
    s.renderer.commands.some(
      (command) => command.type === "code-editor" && command.action.type === "undo",
    ),
  ).toBe(true);
  s.view.dispose();
});

test("Start and End lead the toolbar; the debugger shows only while running", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  expect(button("Start").state.content.tooltip).toBe("Start (F5)");
  expect(button("Start").state.control.enabled).not.toBe(false);
  expect(button("End").state.control.enabled).toBe(false);
  for (const label of ["Break", "Step Into", "Step Over", "Step Out", "Apply Code Changes"])
    expect(button(label).state.layout.hidden).toBe(true);
  s.key("F5");
  expect(s.calls).toContain("run");
  s.runState.set("running");
  expect(button("Start").state.control.enabled).toBe(false);
  expect(button("End").state.control.enabled).not.toBe(false);
  for (const label of ["Break", "Step Into", "Step Over", "Step Out"])
    expect(button(label).state.layout.hidden).toBe(false);
  expect(button("Step Into").state.content.tooltip).toBe("Step Into (F8)");
  expect(button("Step Out").state.content.tooltip).toBe("Step Out (Ctrl+Shift+F8)");
  // End is one plain click; Restart is the titlebar menu's and Shift+F5.
  expect(button("End").state.content.tooltip).toBe("End");
  press("End");
  expect(s.calls).toContain("end");
  // The toolbar's run state says it is running: no banner under the toolbar.
  expect(texts(s.view.root).some((t) => t.startsWith("Running —"))).toBe(false);
  s.key("F5", { shift: true });
  expect(s.calls).toContain("restart");
  s.view.dispose();
});

test("End is enabled while a test is being debugged, and ends it", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  expect(button("End").state.control.enabled).toBe(false);
  s.tests.debugging.set(true);
  expect(button("End").state.control.enabled).not.toBe(false);
  press("End");
  expect(s.calls).toContain("end");
  s.tests.debugging.set(false);
  expect(button("End").state.control.enabled).toBe(false);
  s.view.dispose();
});

test("the toolbar target picker follows project edits and directs Start and Step Into", () => {
  const s = setup();
  const picker = descendants(s.view.root).find(
    (node): node is Select => node instanceof Select && node.state.semantics.label === "Run target",
  )!;
  expect(picker.getEntries()).toEqual([
    { value: "", label: "Default" },
    { value: "form-app", label: "Form App (Window)" },
  ]);
  s.project.setInfo({
    app: {
      ...s.project.project.get().project.app,
      entries: [
        { id: "window", label: "Window", kind: "app", category: "app", startup: "f_1" },
        {
          id: "wall",
          label: "Wallpaper",
          kind: "wallpaper",
          category: "wallpaper",
          startup: "f_1",
        },
      ],
    },
  });
  expect(picker.getEntries().map((entry) => "value" in entry && entry.value)).toEqual([
    "",
    "window",
    "wall",
  ]);
  s.renderer.emit({ type: "change", id: picker.id, value: "wall", checked: null });
  expect(picker.getValue()).toBe("wall");
  s.key("F5");
  s.key("F8");
  expect(s.calls).toContain("run:wall");
  expect(s.calls).toContain("run:step-into:wall");
  s.runState.set("running");
  expect(picker.state.semantics.disabled).toBe(true);
  s.runState.set("idle");
  s.project.setInfo({
    app: { ...s.project.project.get().project.app, entries: [] },
  });
  expect(picker.getValue()).toBe("");
  const callsBefore = s.calls.length;
  s.key("F5");
  expect(s.calls).toHaveLength(callsBefore);
  expect(picker.state.semantics.disabled).toBe(true);
  for (const label of ["Start", "Make App"])
    expect(
      descendants(s.view.root).find(
        (node) => node.kind === "button" && node.state.semantics.label === label,
      )?.state.control.enabled,
    ).toBe(false);
  s.view.dispose();
});

test("Project Preferences opens a document tab and clears the form inspector", async () => {
  const s = setup();
  const { press } = pressOf(s);
  press("Project Preferences");
  expect(s.project.activeTab.get()).toBe("preferences:project");
  expect(s.project.tabs.get().filter((tab) => tab.kind === "preferences")).toHaveLength(1);
  press("Project Preferences");
  expect(s.project.tabs.get().filter((tab) => tab.kind === "preferences")).toHaveLength(1);
  expect(texts(s.view.root)).toContain("Select a Form Designer tab to inspect its properties.");
  s.view.dispose();
});

test("the run state reads Running, then where the program paused", () => {
  const s = setup();
  const state = () =>
    descendants(s.view.root).find(
      (n) =>
        n instanceof Button &&
        n.state.content.text !== undefined &&
        /^(Running|Paused|Starting)/.test(n.state.content.text ?? ""),
    );
  expect(state()).toBeUndefined();
  s.runState.set("running");
  expect(state()!.state.content.text).toBe("Running");
  expect(state()!.state.layout.hidden).not.toBe(true);
  s.pause.set({ reason: "pause", unit: "f_1", line: 2, frames: [], globals: [] });
  expect(state()!.state.content.text).toBe("Paused at Form1:2");
  // It is the only word on break mode: no banner under the toolbar.
  expect(texts(s.view.root).some((t) => t.startsWith("Break mode"))).toBe(false);
  // A click shows that line (the Code tab needs a real editor: checked in
  // the browser).
  expect(state()!.state.content.tooltip).toBe("Show the line the program stopped at");
  s.runState.set("ended");
  s.pause.set(null);
  expect(state()).toBeUndefined();
  s.view.dispose();
});

test("the Project Add menu creates units; Make App stays in the main toolbar", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  press("Make App");
  expect(s.calls).toContain("make-app");
  const add = button("Add") as Button;
  expect(add.state.semantics.hasPopup).toBe("menu");
  const rows = rowsOf(add.getMenu()!);
  expect(labels(rows)).toEqual([
    "Form",
    "Module",
    "Test",
    "UserControl",
    "Record",
    "Resource…",
    "Help Document",
  ]);
  const forms = s.project.project.get().forms.length;
  rows.find((row) => row.getText() === "Form")!.click();
  const modules = s.project.project.get().modules.length;
  rows.find((row) => row.getText() === "Module")!.click();
  rows.find((row) => row.getText() === "Help Document")!.click();
  return Promise.resolve().then(async () => {
    await new Promise((r) => setTimeout(r, 0));
    expect(s.project.project.get().forms.length).toBe(forms + 1);
    expect(s.project.project.get().modules.length).toBe(modules + 1);
    expect(
      s.project.project.get().resources?.find((resource) => resource.name === "Help.md"),
    ).toEqual({ name: "Help.md", text: "# Help\n\n" });
    expect(s.project.activeTab.get()).toBe("resource:Help.md");
    s.runState.set("running");
    expect(button("Add").state.control.enabled).toBe(false);
    expect(button("Make App").state.control.enabled).toBe(false);
    s.view.dispose();
  });
});

test("F8 in design starts stopped at the first line; in break mode it steps in", () => {
  const s = setup();
  const { button } = pressOf(s);
  // Step Over starts stopped too (VB6's Shift+F8).
  s.key("F8", { shift: true });
  expect(s.calls).toContain("run:step-into");
  s.calls.length = 0;
  s.key("F8");
  expect(s.calls).toContain("run:step-into");
  s.runState.set("running");
  expect(button("Step Into").state.control.enabled).toBe(false);
  s.pause.set({
    reason: "pause",
    unit: "f_1",
    line: 2,
    frames: [],
    globals: [],
  });
  expect(button("Start").state.content.tooltip).toBe("Continue (F5)");
  expect(button("Step Into").state.control.enabled).not.toBe(false);
  s.key("F8");
  expect(s.calls).toContain("resume:stepInto");
  s.view.dispose();
});

test("Apply Code Changes shows only for an unapplied code edit while running", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  expect(button("Apply Code Changes").state.layout.hidden).toBe(true);
  s.project.running.set(true);
  s.runState.set("running");
  const applied = () => new Map([["f_1", s.store.code.get()]]);
  s.appliedCode.set(applied());
  expect(button("Apply Code Changes").state.layout.hidden).toBe(true);
  // Code stays editable while running; the form does not.
  s.store.setCode(`${s.store.code.get()}\n// edited`);
  expect(s.store.code.get()).toEndWith("// edited");
  expect(button("Apply Code Changes").state.layout.hidden).toBe(false);
  press("Apply Code Changes");
  expect(s.calls).toContain("apply");
  s.appliedCode.set(applied());
  expect(button("Apply Code Changes").state.layout.hidden).toBe(true);
  s.view.dispose();
});

test("the Properties panel goes inert and dim while the program runs, and back on End", () => {
  const s = setup();
  const panel = descendants(s.view.root).find(
    (n) => n.state.semantics.label === "Properties" && n.childNodes.includes(s.view.grid),
  )!;
  expect(panel.state.semantics.inert).not.toBe(true);
  expect(panel.state.paint.opacity).toBe(1);
  s.runState.set("running");
  expect(panel.state.semantics.inert).toBe(true);
  expect(panel.state.paint.opacity).toBe(0.5);
  s.runState.set("ended");
  expect(panel.state.semantics.inert).not.toBe(true);
  expect(panel.state.paint.opacity).toBe(1);
  s.view.dispose();
});

test("F10, F11 and Shift+F11 step beside VB's F8 keys", () => {
  const s = setup();
  s.runState.set("running");
  s.pause.set({ reason: "pause", unit: "f_1", line: 2, frames: [], globals: [] });
  s.key("F10");
  s.key("F11");
  s.key("F11", { shift: true });
  expect(s.calls.filter((c) => c.startsWith("resume:"))).toEqual([
    "resume:stepOver",
    "resume:stepInto",
    "resume:stepOut",
  ]);
  s.view.dispose();
});

test("the Form Layout, Color Palette and Object Browser panels are gone", () => {
  const s = setup();
  const labels = s.view.dock.viewMenuItems().map((item) => item.getText());
  for (const gone of ["Form Layout", "Color Palette", "Object Browser"])
    expect(labels).not.toContain(gone);
  expect(labels).toContain("Outline");
  const tips = descendants(s.view.root)
    .filter((n) => n.kind === "button")
    .map((n) => n.state.content.tooltip);
  for (const gone of ["Form Layout", "Color Palette", "Object Browser"])
    expect(tips).not.toContain(gone);
  s.view.dispose();
});

test("in front of a Code tab the Outline lists the file's classes and members", () => {
  const s = setup();
  s.store.setCode("class Form1 is Form {\n  total(a, b) {\n    return a + b\n  }\n}\n");
  const codeOutline = () =>
    descendants(s.view.root).find((n) => n.state.semantics.label === "Code Outline")!;
  const shown = (n: WidgetNode | undefined): boolean =>
    !!n && n.state.layout.hidden !== true && (!n.parent || shown(n.parent));
  expect(shown(codeOutline())).toBe(false);
  s.key("F7");
  expect(shown(codeOutline())).toBe(true);
  expect(texts(codeOutline())).toEqual(expect.arrayContaining(["Form1", "total(a, b)"]));
  s.view.dispose();
});

test("a press on a docked panel leaves the panels on the editor window's tab; a press in the documents takes them back", () => {
  const s = setup();
  const form = s.project.addForm();
  s.project.openDesign(form);
  s.project.moveTabToWindow(`design:${form}`, "editor1");
  expect(s.project.frontWindow.get()).toBe("editor1");
  const root = s.view.root;
  const nameRow = descendants(root).find((node) => node.state.content.text === "(Name)")!;
  const press = (id: string) =>
    s.renderer.emit({
      type: "pointer",
      id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 1,
      clientY: 1,
      pressure: 0.5,
      bounds: { left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  press(nameRow.id);
  expect(s.project.frontWindow.get()).toBe("editor1");
  // A press among the main window's documents (its tab strip) takes them back.
  const tabRow = descendants(root).find((node) => node.state.content.text === "Form1 [Design]")!;
  press(tabRow.id);
  expect(s.project.frontWindow.get()).toBe("main");
});

test("a tab's title follows a rename after the tab list has changed", () => {
  const s = setup();
  const form = s.project.addForm();
  s.project.openDesign(form);
  const other = s.project.addForm();
  s.project.openDesign(other);
  expect(s.project.storeOf(form)!.renameObject("", "Main")).toBeNull();
  expect(texts(s.view.root)).toContain("Main [Design]");
});

test("Bindings panel follows the active form and edits to its bindings", () => {
  const s = setup();
  s.view.dock.show("bindings").activatePanel("bindings");
  expect(labels(s.view.viewMenuItems())).toContain("Bindings");
  expect(texts(s.view.root)).toContain("Form1 · No bindings.");
  s.store.armCreate("Text");
  s.pointer("down", 20, 30);
  s.pointer("up", 20, 30);
  const control = s.store.doc.get().controls[0]!;
  s.store.selectOnly(control.id);
  expect(s.store.bindFormula("text", '"Hello"', false)).toBeNull();
  expect(texts(s.view.root)).toContain("Form1 · 1 binding");
  const other = s.project.addForm();
  s.project.openDesign(other);
  expect(texts(s.view.root)).toContain("Form2 · No bindings.");
  s.project.openDesign("f_1");
  expect(texts(s.view.root)).toContain("Form1 · 1 binding");
  s.store.selectOnly(control.id);
  s.store.unbind("text");
  expect(texts(s.view.root)).toContain("Form1 · No bindings.");
  s.view.dispose();
});

test("the Tests panel lists results and shows the selected failure's detail", () => {
  const s = setup();
  s.view.dock.show("tests");
  s.tests.begin([
    {
      file: "t_1",
      name: "MathTests",
      outline: [
        { line: 2, kind: "suite", name: "Math", path: ["Math"] },
        { line: 3, kind: "test", name: "adds", path: ["Math", "adds"] },
        { line: 6, kind: "test", name: "fails", path: ["Math", "fails"] },
      ],
    },
  ]);
  s.tests.result({
    file: "t_1",
    path: ["Math", "adds"],
    status: "pass",
    ms: 12,
    output: [{ source: "test", text: "hello" }],
  });
  s.tests.result({
    file: "t_1",
    path: ["Math", "fails"],
    status: "fail",
    ms: 3.4,
    output: [],
    failure: {
      message: "Expected 2 to be 3",
      line: 7,
      expected: "3",
      actual: "2",
      stack: [{ line: 7, fn: "fn(_) block" }],
    },
  });
  s.tests.finish({ passed: 1, failed: 1, skipped: 0, newSnapshots: 0, ms: 20 });
  let all = texts(s.view.root);
  expect(all).toContain("Math › adds");
  expect(all).toContain("Math › fails");
  expect(all).toContain("12 ms");
  expect(all).toContain("1 passed, 1 failed (20 ms)");
  expect(all).toContain("Select a test to see its output.");

  s.tests.selected.set(rowId("t_1", ["Math", "fails"]));
  all = texts(s.view.root);
  expect(all).toContain("Math › fails — Failed (3 ms)");
  expect(all).toContain("Expected 2 to be 3");
  expect(all).toContain("at fn(_) block (line 7)");
  expect(all).toContain("Go to line 7");
  s.view.dispose();
});

test("a test's commands: Run, Debug, and Go to Test when it has a line", () => {
  const calls: string[] = [];
  const items = testCommandItems({
    run: () => calls.push("run"),
    debug: () => calls.push("debug"),
    goTo: () => calls.push("go"),
  });
  expect(items.map((item) => item.getText())).toEqual(["Run", "Debug", "Go to Test"]);
  for (const item of items) item.click();
  expect(calls).toEqual(["run", "debug", "go"]);
  // A ▶'s menu has no Go to Test (it is on that line already).
  expect(
    testCommandItems({ run: () => {}, debug: () => {} }).map((item) => item.getText()),
  ).toEqual(["Run", "Debug"]);
  const noLine = testCommandItems({ run: () => {}, debug: () => {}, goTo: null });
  expect(noLine[2]!.isEnabled()).toBe(false);
});

test("a test row's output: its own lines as printed, the program's marked", () => {
  const row = {
    id: "x",
    file: "t_1",
    fileName: "T",
    path: [],
    line: null,
    status: "pass" as const,
    ms: 1,
    result: {
      file: "t_1",
      path: [],
      status: "pass" as const,
      ms: 1,
      output: [
        { source: "test" as const, text: "before" },
        { source: "program" as const, text: "clicked" },
      ],
    },
  };
  expect(testOutputEntries(row)).toEqual([
    { kind: "stdout", text: "before" },
    { kind: "info", text: "program: clicked" },
  ]);
  expect(testRowName(row)).toBe("T");
});

// ── The designer paints bound rows' live values (the headless preview) ───────

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Place one control of `type` on the open form and bind `key` to `formula`. */
function bindOne(s: ReturnType<typeof setup>, type: string, key: string, formula: string) {
  const added = s.store.addControlBelow(type);
  if ("error" in added) throw new Error(added.error);
  s.store.selectOnly(added.id);
  expect(s.store.bindFormula(key, formula, false)).toBeNull();
  return added.id;
}

test("a bound Text row shows its formula until the preview lands, then its previewed value", async () => {
  const requests: string[] = [];
  let answer: BoundPreview = { values: new Map() };
  const s = setup(async (_project, form) => {
    requests.push(form);
    return answer;
  });
  const id = bindOne(s, "Text", "text", "Data.greeting");
  answer = { values: new Map([[id, { text: "hi there" }]]) };
  // Before the preview: the formula, as today.
  expect(texts(s.wrappers()[0]!)).toContain("= Data.greeting");
  s.clock.fire();
  await settle();
  expect(requests).toEqual(["Form1"]);
  expect(texts(s.wrappers()[0]!)).toContain("hi there");
  expect(texts(s.wrappers()[0]!)).not.toContain("= Data.greeting");
  // The document is untouched, so Properties still shows the row as bound.
  const stored = s.store.doc.get().controls[0]!;
  expect(stored.binds?.text?.formula).toBe("Data.greeting");
  expect(stored.props.text).not.toBe("hi there");
  s.view.dispose();
});

test("a bound boolean row paints the previewed value", async () => {
  const s = setup(async (project) => ({
    values: new Map([[project.forms[0]!.doc.controls[0]!.id, { checked: true }]]),
  }));
  bindOne(s, "Checkbox", "checked", "S.on");
  const checked = () =>
    descendants(s.wrappers()[0]!).some((n) => n.state.semantics.checked === true);
  expect(checked()).toBe(false);
  s.clock.fire();
  await settle();
  expect(checked()).toBe(true);
  s.view.dispose();
});

test("a form with no bound rows never boots a preview", async () => {
  const calls: string[] = [];
  const s = setup(async (_p, form) => {
    calls.push(form);
    return { values: new Map() };
  });
  s.store.addControlBelow("Text");
  s.store.addControlBelow("Button");
  expect(s.clock.count()).toBe(0);
  s.clock.fire();
  await settle();
  expect(calls).toEqual([]);
  // Binding a row is what makes it worth asking.
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1"]);
  s.view.dispose();
});

test("no preview boots while the program runs, and one follows when it ends", async () => {
  const calls: number[] = [];
  const s = setup(async () => {
    calls.push(1);
    return { values: new Map() };
  });
  bindOne(s, "Text", "text", "Data.greeting");
  s.runState.set("running");
  s.clock.fire();
  await settle();
  expect(calls).toHaveLength(0);
  s.runState.set("ended");
  s.clock.fire();
  await settle();
  expect(calls).toHaveLength(1);
  s.view.dispose();
});

test("leaving the Design tab aborts the preview in flight; coming back asks again for the answer still owed", async () => {
  const flights: { form: string; signal: AbortSignal | undefined }[] = [];
  const s = setup(
    (_project, form, opts) =>
      new Promise<BoundPreview>(() => {
        flights.push({ form, signal: opts?.signal });
      }),
  );
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  expect(flights).toHaveLength(1);
  expect(flights[0]!.signal!.aborted).toBe(false);
  const other = s.project.addForm();
  s.project.openDesign(other);
  expect(flights[0]!.signal!.aborted).toBe(true);
  // Back with nothing changed, but the answer was never delivered: ask again.
  s.project.openDesign("f_1");
  s.clock.fire();
  expect(flights).toHaveLength(2);
  s.view.dispose();
});

test("coming back to a Design tab whose preview landed boots nothing", async () => {
  const calls: string[] = [];
  const s = setup(async (_p, form) => {
    calls.push(form);
    return { values: new Map() };
  });
  const other = s.project.addForm();
  s.project.openDesign("f_1");
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1"]);
  s.project.openDesign(other);
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1"]);
  // Changed while away: it asks again.
  s.project.openDesign(other);
  s.store.addControlBelow("Button");
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1", "Form1"]);
  s.view.dispose();
});

test("disposing the view aborts a preview in flight", async () => {
  let signal: AbortSignal | undefined;
  const s = setup(
    (_p, _f, opts) =>
      new Promise<BoundPreview>(() => {
        signal = opts?.signal;
      }),
  );
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  expect(signal?.aborted).toBe(false);
  s.view.dispose();
  expect(signal?.aborted).toBe(true);
});

test("two forms keep their own previewed values", async () => {
  const s = setup(async (project, form) => {
    const doc = project.forms.find((f) => f.doc.form.name === form)!.doc;
    return { values: new Map([[doc.controls[0]!.id, { text: `from ${form}` }]]) };
  });
  bindOne(s, "Text", "text", "Data.greeting");
  const other = s.project.addForm();
  s.project.openDesign(other);
  const second = s.project.storeOf(other)!;
  const added = second.addControlBelow("Text");
  if ("error" in added) throw new Error(added.error);
  second.selectOnly(added.id);
  expect(second.bindFormula("text", "Data.other", false)).toBeNull();
  s.clock.fire();
  await settle();
  expect(texts(s.wrappers()[0]!)).toContain("from Form2");
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(texts(s.wrappers()[0]!)).toContain("from Form1");
  expect(texts(s.wrappers()[0]!)).not.toContain("from Form2");
  s.view.dispose();
});

test("a preview error is one Output line per distinct message, across forms", async () => {
  const s = setup(async () => ({ values: new Map(), error: "Data is not defined" }));
  s.view.dock.show("output").activatePanel("output");
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  const other = s.project.addForm();
  s.project.openDesign(other);
  const second = s.project.storeOf(other)!;
  const added = second.addControlBelow("Text");
  if ("error" in added) throw new Error(added.error);
  second.selectOnly(added.id);
  expect(second.bindFormula("text", "Data.other", false)).toBeNull();
  s.clock.fire();
  await settle();
  const lines = texts(s.view.root).filter((t) => t.includes("Data is not defined"));
  expect(lines).toHaveLength(1);
  s.view.dispose();
});

test("a Design | Code split keeps previewing while the Code tab has the focus", async () => {
  const calls: string[] = [];
  const s = setup(async (_p, form) => {
    calls.push(form);
    return { values: new Map() };
  });
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1"]);
  // Code beside Design, the focus in Code: the Design tab is still shown.
  s.project.openCode("f_1");
  s.view.tabs.splitTab(codeTabId("f_1"), "right");
  expect(s.project.activeTab.get()).toBe(codeTabId("f_1"));
  s.store.addControlBelow("Button");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Form1", "Form1"]);
  s.view.dispose();
});
