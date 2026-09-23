import { afterEach, expect, test } from "bun:test";
import { createBreakpointStore } from "./debug-model.ts";
import type { RunPause } from "../../wrench-runtime/runtime.ts";
import type { RecordingRenderer, WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../../sdk/gui/test-environment.ts";
import { setPersistentValueStore } from "../../../sdk/platform/renderer/persistent-storage.ts";
import { Box, Window } from "../../../sdk/gui/toolkit.ts";
import type { CodeHistory } from "./code-view.ts";
import { blankProject } from "../../wrench-runtime/project-model.ts";
import { createProjectStore } from "./project-store.ts";
import { buildWrenchView } from "./view.ts";
import { signal } from "../../../sdk/gui/reactive.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";

afterEach(() => setPersistentValueStore({ read: () => null, write: () => false }));

function recordingWindow(target = "test-window"): { root: Window; renderer: RecordingRenderer } {
  // Mounted in a recording UI environment: the view's popups (right-click
  // menu) resolve their environment through the window.
  const { environment, renderer } = recordingEnvironment();
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = environment.mount(root);
  root.own(() => mounted.unmount());
  root.reveal(false);
  root.selectInputLead(true);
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

function setup() {
  const values = new Map<string, string>();
  setPersistentValueStore({
    read: (name) => values.get(name) ?? null,
    write: (name, value) => {
      values.set(name, value);
      return true;
    },
  });
  const { root: window, renderer } = recordingWindow();
  const calls: string[] = [];
  const installed: CodeHistory[] = [];
  const runState = signal<"idle" | "starting" | "running" | "ended">("idle");
  const pause = signal<RunPause | null>(null);
  const appliedCode = signal<ReadonlyMap<string, string> | null>(null);
  const project = createProjectStore(blankProject());
  const store = project.storeOf("f_1")!;
  const view = buildWrenchView(window, project, {
    onHelp: () => calls.push("help"),
    onNewProject: () => calls.push("new-project"),
    onRejected: (message) => calls.push(`rejected:${message}`),
    promptHandlerName: async () => null,
    pickPath: async () => null,
    onOptions: () => calls.push("options"),
    settings: signal(DEFAULT_SETTINGS),
    formatToolbar: signal(true),
    runState,
    appliedCode,
    onApplyCode: () => calls.push("apply"),
    onRun: (mode) => calls.push(mode ? `run:${mode}` : "run"),
    onEnd: () => calls.push("end"),
    onRestart: () => calls.push("restart"),
    libraryScope: signal([]),
    onHelpClass: (className) => calls.push(`help:${className}`),
    onImmediate: (line) => calls.push(`immediate:${line}`),
    onWatchesChanged: () => calls.push("watches"),
    pickText: async () => null,
    projectTitle: signal("Untitled"),
    onProjectProperties: () => calls.push("project-properties"),
    onRemove: (unit) => calls.push(`remove:${unit}`),
    historyPanel: () => new Box(),
    onHistory: () => calls.push("history"),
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
  };
}

test("the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout", () => {
  const s = setup();
  expect(s.renderer.mounts).toHaveLength(1);
  const all = texts(s.view.root);
  // No menubar: the toolbar is icon buttons with tooltips, no dropdowns.
  for (const label of ["File", "Edit", "View"]) expect(all).not.toContain(label);
  const tips = descendants(s.view.root)
    .filter((n) => n.kind === "button")
    .map((n) => n.state.content.tooltip)
    .filter(Boolean);
  for (const tip of ["Undo", "Redo", "Delete", "Toolbox", "Properties", "Wrench Help"])
    expect(tips).toContain(tip);
  expect(descendants(s.view.root).some((n) => n instanceof MenuButton)).toBe(false);
  // The Toolbox is the shared ToolPalette: icon cells named for each tool.
  const palette = descendants(s.view.root).find(
    (n) => n.state.semantics.label === "Toolbox" && n.state.semantics.role === "toolbar",
  );
  expect(palette?.state.semantics.role).toBe("toolbar");
  // Its list/icons toggle leads; the tool cells follow.
  const buttons = descendants(palette!).filter((n) => n.state.semantics.role === "button");
  expect(buttons.slice(0, 2).map((n) => n.state.content.tooltip)).toEqual([
    "List view",
    "Icon view",
  ]);
  const cells = buttons.slice(2);
  expect(cells.map((n) => n.state.semantics.label)).toEqual(
    expect.arrayContaining(["Pointer", "Label", "Button"]),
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
  s.store.armCreate("button");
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

  s.store.armCreate("label");
  s.pointer("down", 200, 100);
  s.pointer("move", 290, 150);
  s.pointer("up", 290, 150);
  const label = s.store.doc.get().controls[1];
  expect(label).toMatchObject({ name: "label1", x: 200, y: 100, width: 90, height: 50 });
  expect(s.wrappers()).toHaveLength(2);
  s.view.dispose();
});

test("move, resize, and the form's Artboard handle commit one change each and keep the widget alive", () => {
  const s = setup();
  s.store.armCreate("button");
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
  s.store.armCreate("label");
  s.pointer("down", 20, 20);
  s.pointer("up", 20, 20);
  s.store.armCreate("label");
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
  s.store.armCreate("button");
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

import { Input, MenuButton, Select, TextArea } from "../../../sdk/gui/toolkit.ts";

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
    "Text",
    "Resizable",
    "Titlebar",
    "Closable",
    "StartUpPosition",
    "BackColor",
    "Width",
    "Height",
  ])
    expect(all).toContain(label);
  expect(
    descendants(s.view.root).some((n) => n instanceof Select && (n as Select).getValue() === ""),
  ).toBe(true);
  expect((gridEditor(s, "Width") as Input).getValue()).toBe("480");

  s.store.armCreate("button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const after = texts(s.view.root);
  for (const label of [
    "(Name)",
    "Text",
    "Enabled",
    "Left",
    "Top",
    "ForeColor",
    "Font",
    "ToolTipText",
  ])
    expect(after).toContain(label);
  expect((gridEditor(s, "(Name)") as Input).getValue()).toBe("button1");
  expect((gridEditor(s, "Left") as Input).getValue()).toBe("40");
  expect(after).toContain("button1  Button");

  // Selecting a row shows its description; the key sticks across objects.
  s.store.propertyKey.set("text");
  expect(texts(s.view.root)).toContain(
    "The text displayed on the button. An & before a letter makes it the access key.",
  );
  s.store.selection.set([]);
  expect(s.store.propertyKey.get()).toBe("text");
  expect(texts(s.view.root)).toContain("The text in the form's title bar at run time.");
  s.view.dispose();
});

test("a grid edit previews live, commits one undo step, and a bad name is rejected", () => {
  const s = setup();
  s.store.armCreate("button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const caption = gridEditor(s, "Text")!;
  s.renderer.emit({ type: "input", id: caption.id, value: "G" });
  s.renderer.emit({ type: "input", id: caption.id, value: "Go" });
  // The retained Button under the design surface follows the preview.
  const button = descendants(s.wrappers()[0]!).find((n) => n.kind === "button");
  expect(button?.state.content.text).toBe("Go");
  expect(s.store.history.canUndo()).toBe(true); // the create
  s.renderer.emit({ type: "change", id: caption.id, value: "Go", checked: null });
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
  s.renderer.emit({ type: "change", id: name.id, value: "bad name", checked: null });
  expect(s.store.doc.get().controls[0]?.name).toBe("button1");
  expect((name as Input).getValue()).toBe("button1");
  expect(s.calls).toEqual([
    "rejected:Control and menu item names start with a lowercase letter and use only letters, digits, and underscores (not ending in one).",
  ]);
  s.view.dispose();
});

test("type-to-edit lands the typed key in Caption; keys in a field never reach the designer", () => {
  const s = setup();
  s.store.armCreate("button");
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
  // Undo/redo chords from the designer.
  s.renderer.emit({ type: "change", id: gridEditor(s, "Text")!.id, value: "G", checked: null });
  expect(s.key("z", { meta: true }).handled).toBe(true);
  expect(s.store.doc.get().controls[0]?.props.text).toBe("button1");
  s.view.dispose();
});

test("toolbar buttons run their commands and track state", () => {
  const s = setup();
  const button = (tip: string) =>
    descendants(s.view.root).find((n) => n.kind === "button" && n.state.content.tooltip === tip)!;
  const press = (tip: string) =>
    s.renderer.emit({
      type: "press",
      id: button(tip).id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  expect(button("Undo").state.control.enabled).toBe(false);
  expect(button("Delete").state.control.enabled).toBe(false);
  s.store.armCreate("label");
  s.pointer("down", 20, 20);
  s.pointer("up", 20, 20);
  expect(button("Undo").state.control.enabled).toBe(true);
  expect(button("Delete").state.control.enabled).toBe(true);
  press("Delete");
  expect(s.store.doc.get().controls).toHaveLength(0);
  press("Undo");
  expect(s.store.doc.get().controls).toHaveLength(1);
  expect(button("Redo").state.control.enabled).toBe(true);
  press("Redo");
  expect(s.store.doc.get().controls).toHaveLength(0);
  expect(button("Properties").state.semantics.pressed).toBe(true);
  press("Properties");
  expect(s.view.dock.isVisible("properties").get()).toBe(false);
  expect(button("Properties").state.semantics.pressed).toBe(false);
  press("Wrench Help");
  expect(s.calls).toEqual(["help"]);
  s.view.dispose();
});

test("edit, z-order and Format toolbars; arrows nudge; the Format menu mirrors the toolbar", () => {
  const s = setup();
  const button = (tip: string) =>
    descendants(s.view.root).find((n) => n.kind === "button" && n.state.content.tooltip === tip)!;
  const press = (tip: string) =>
    s.renderer.emit({
      type: "press",
      id: button(tip).id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  for (const tip of ["Cut", "Copy", "Paste", "Duplicate", "Bring to Front", "Send to Back"])
    expect(button(tip).state.control.enabled).toBe(false);
  expect(button("Options").state.control.enabled).not.toBe(false);
  expect(button("Align Lefts").state.control.enabled).toBe(false);
  for (const x of [20, 150]) {
    s.store.armCreate("button");
    s.pointer("down", x, 20 + x / 10);
    s.pointer("up", x, 20 + x / 10);
  }
  const ids = s.store.doc.get().controls.map((c) => c.id);
  s.store.selection.set([ids[1]!, ids[0]!]);
  expect(button("Align Lefts").state.control.enabled).toBe(true);
  press("Align Lefts");
  expect(s.store.doc.get().controls.map((c) => c.x)).toEqual([150, 150]);
  press("Copy");
  expect(button("Paste").state.control.enabled).toBe(true);
  press("Paste");
  expect(s.store.doc.get().controls).toHaveLength(4);
  press("Lock Controls");
  expect(button("Lock Controls").state.semantics.pressed).toBe(true);
  expect(button("Align Tops").state.control.enabled).toBe(false);
  press("Lock Controls");
  s.store.selection.set([ids[0]!]);
  expect(s.key("ArrowRight").handled).toBe(true);
  expect(s.store.doc.get().controls[0]!.x).toBe(160);
  expect(s.key("ArrowRight", { inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls[0]!.x).toBe(160);
  const menu = s.view.formatMenuItems();
  expect(menu.map((item) => item.label ?? "—")).toEqual([
    "Align",
    "Make Same Size",
    "Horizontal Spacing",
    "Vertical Spacing",
    "Center in Form",
    "—",
    "Lock Controls",
  ]);
  s.view.dispose();
});

test("document undo follows the Code tab instead of the form history", () => {
  const s = setup();
  s.store.armCreate("button");
  s.pointer("down", 20, 30);
  s.pointer("up", 20, 30);
  expect(s.store.doc.get().controls).toHaveLength(1);
  expect(s.view.history.get()).toBe(s.store.history);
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

test("New Project, then Run, End and Restart lead the first toolbar; a live Run locks the designer", () => {
  const s = setup();
  const buttons = descendants(s.view.root).filter((n) => n.kind === "button");
  const tips = buttons.map((n) => n.state.content.tooltip).filter(Boolean);
  expect(tips.slice(0, 4)).toEqual(["New Project…", "Start (F5)", "End", "Restart (Shift+F5)"]);
  const button = (tip: string) => buttons.find((n) => n.state.content.tooltip === tip)!;
  expect(button("Start (F5)").state.control.enabled).not.toBe(false);
  expect(button("End").state.control.enabled).toBe(false);
  s.key("F5");
  expect(s.calls).toContain("run");
  s.runState.set("running");
  expect(button("Start (F5)").state.control.enabled).toBe(false);
  expect(button("End").state.control.enabled).not.toBe(false);
  expect(texts(s.view.root).some((t) => t.startsWith("Running — the form"))).toBe(true);
  s.key("F5", { shift: true });
  expect(s.calls).toContain("restart");
});

test("F8 in design starts stopped at the first line; in break mode it steps in", () => {
  const s = setup();
  const button = () =>
    descendants(s.view.root).find((n) => n.state.content.tooltip === "Step Into (F8)")!;
  expect(button().state.control.enabled).not.toBe(false);
  s.key("F8");
  expect(s.calls).toContain("run:step-into");
  s.runState.set("running");
  expect(button().state.control.enabled).toBe(false);
  s.pause.set({
    reason: "pause",
    unit: "f_1",
    line: 2,
    frames: [],
    globals: [],
  });
  expect(button().state.control.enabled).not.toBe(false);
  s.key("F8");
  expect(s.calls).toContain("resume:stepInto");
  s.view.dispose();
});

test("Apply Code Changes lights up only for an unapplied code edit while running", () => {
  const s = setup();
  const button = () =>
    descendants(s.view.root).find((n) => n.state.content.tooltip === "Apply Code Changes")!;
  expect(button().state.control.enabled).toBe(false);
  s.project.running.set(true);
  s.runState.set("running");
  const applied = () => new Map([["f_1", s.store.code.get()]]);
  s.appliedCode.set(applied());
  expect(button().state.control.enabled).toBe(false);
  // Code stays editable while running; the form does not.
  s.store.setCode(`${s.store.code.get()}\n// edited`);
  expect(s.store.code.get()).toEndWith("// edited");
  expect(button().state.control.enabled).not.toBe(false);
  s.renderer.emit({
    type: "press",
    id: button().id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(s.calls).toContain("apply");
  s.appliedCode.set(applied());
  expect(button().state.control.enabled).toBe(false);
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
  const labels = s.view.dock.viewMenuItems().map((item) => ("label" in item ? item.label : ""));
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
