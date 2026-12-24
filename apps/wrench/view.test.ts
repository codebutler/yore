import { propertyAt } from "../../sdk/std/record.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { createBreakpointStore } from "./debug-model.ts";
import type { RunPause } from "../../sdk/wren/runtime/runtime.ts";
import type { RecordingRenderer, WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { Box, type ToolPalette, Window, Button, Text } from "../../sdk/gui/toolkit.ts";
import { DesignSurface } from "../../sdk/gui/tools.ts";
import { Menu, menuOpening } from "../../sdk/gui/internal/menu-tree.ts";
import { paletteGroups, searchRows } from "../../sdk/gui/internal/palette-model.ts";
import type { CodeHistory } from "./code-view.ts";
import { formAppProject } from "../../sdk/wren/runtime/project-model.ts";
import { codeTabId, createProjectStore } from "./project-store.ts";
import type { BoundPreview } from "../../sdk/wren/runtime/design-preview.ts";
import type { PreviewAnswer } from "./live-preview.ts";
import { buildWrenchView, type WrenchViewOpts } from "./view.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { WRENCH_SHORTCUTS, wrenchChords } from "./store.ts";
import { signal } from "../../sdk/std/signal.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { createTestsModel, rowId } from "./tests-model.ts";
import { testOutputEntries, testRowName, testCommandItems } from "./tests-view.ts";

let releaseStorage = () => {};
afterEach(() => {
  releaseStorage();
});

function recordingWindow(target = "test-window"): { root: Window; renderer: RecordingRenderer } {
  // Mounted in a recording UI environment: the view's popups (right-click
  // menu) resolve their environment through the window.
  const { environment, renderer } = recordingEnvironment();
  // Hug controls ask for their laid-out rectangle during selection updates.
  // This fixture scripts gesture geometry, not layout; an unscripted measure
  // reports not laid out yet, so the designer keeps the model rectangle.
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, request) => {
    if (request.type === "measure")
      for (
        let node = descendants(root).find((n) => n.id === request.id);
        node;
        node = node.parent ?? undefined
      )
        if (node instanceof DesignSurface && node.id !== request.id)
          return {
            type: "rect",
            rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
          };
    return command(tree, request);
  };
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = environment.mount(root);
  root.own(() => {
    mounted.unmount();
  });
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
 *  overflow holder). */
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
  previewBoundValues: PreviewFn = () => fixturePromise(() => ({ values: new Map() })),
  previewTimers: ReturnType<typeof manualClock> = manualClock(),
  overrides: Partial<WrenchViewOpts> = {},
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
  const store = requiredFixtureValue(
    project.storeOf("f_1"),
    'apps/wrench/view.test.ts requires project.storeOf("f_1")',
  );
  const tests = createTestsModel();
  const sharing = signal(false);
  // An app window's standard Edit commands (the window system adds them).
  const stopEdit = addEditCommands(window);
  window.own(stopEdit);
  const { handle: view, dispose } = buildWrenchView(window, project, {
    onRejected: (message) => calls.push(`rejected:${message}`),
    promptHandlerName: () => fixturePromise(() => null),
    pickPath: () => fixturePromise(() => null),
    onOptions: () => calls.push("options"),
    settings: signal(DEFAULT_SETTINGS),
    runState,
    appliedCode,
    onApplyCode: () => calls.push("apply"),
    onRun: (mode, targetId) =>
      calls.push(`${mode ? `run:${mode}` : "run"}${targetId ? `:${targetId}` : ""}`),
    onRunEntry: (id) => calls.push(`run-entry:${String(id)}`),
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
    mayPreview: () => ({ project: project.project.get() }),
    previewAgain: signal(0),
    library: signal(null),
    watchLibraries: () => ({ resolved: signal(null), dispose: () => {} }),
    watchControlPacks: () => ({ packs: signal([]), dispose: () => {} }),
    onOpenLibrary: (path) => calls.push(`open-library:${path}`),
    onHelpClass: (help) => calls.push(`help:${help.wrenClass}`),
    onImmediate: (line) => calls.push(`immediate:${line}`),
    onWatchesChanged: () => calls.push("watches"),
    pickText: () => fixturePromise(() => null),
    projectTitle: signal("Untitled"),
    isPeer: false,
    onMakeApp: () => calls.push("make-app"),
    onRemove: (unit) => calls.push(`remove:${unit}`),
    historyPanel: () => new Box(),
    onWindowHistory: (history) => installed.push(history),
    onShareStatusClick: () => calls.push("share-status"),
    onShare: () => calls.push("share"),
    sharing,
    onPrintSetup: () => calls.push("print-setup"),
    onHelp: () => calls.push("help"),
    breakpoints: createBreakpointStore(),
    pause,
    debug: {
      resume: (action) => calls.push(`resume:${action}`),
      breakNow: () => {},
      runToCursor: () => {},
      setNextStatement: () => {},
      evaluate: () =>
        fixturePromise(() => ({ ok: false, kind: "runtime", message: "not running" })),
      children: () => fixturePromise(() => []),
      breakpointsChanged: () => {},
    },
    ...overrides,
  });
  // The DesignSurface's capture layer is its fourth child (grid, items,
  // chrome, capture) — the same seam design-surface.test.ts drives.
  const surface = requiredFixtureValue(
    view.surface(),
    "apps/wrench/view.test.ts requires view.surface()",
  );
  const capture = surface.childNodes[3];
  const size = () => store.formSize.get();
  const bounds = () => ({
    left: 0,
    top: 0,
    width: size().width,
    height: size().height,
    right: size().width,
    bottom: size().height,
  });
  const baseCommand = renderer.command.bind(renderer);
  let pointerPhase: "down" | "move" | "up" | null = null;
  renderer.command = (tree, command) => {
    if (
      pointerPhase !== null &&
      command.type === "measure" &&
      renderer.commandResults.length === 0
    ) {
      if (command.id === surface.id) return { type: "rect", rect: bounds() };
      if (pointerPhase === "move") {
        // Artboard measures its stage origin on hover moves to decide whether
        // to reveal its resize handles; answer "far away".
        return {
          type: "rect",
          rect: { left: 5000, top: 5000, width: 7, height: 7, right: 5007, bottom: 5007 },
        };
      }
    }
    return baseCommand(tree, command);
  };
  function pointer(phase: "down" | "move" | "up", x: number, y: number, shift = false) {
    pointerPhase = phase;
    try {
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
    } finally {
      pointerPhase = null;
    }
  }
  function key(
    key: string,
    mods: Partial<{ ctrl: boolean; meta: boolean; inText: boolean; shift: boolean }> = {},
  ) {
    // Handled: something took the key (a command, the designer), not merely
    // that the focused widget heard it.
    const result = renderer.mounts[0].inputs.key({
      kind: "down",
      key,
      code: key,
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: mods.shift ?? false,
      alt: false,
      ctrl: mods.ctrl ?? false,
      meta: mods.meta ?? false,
      inText: mods.inText ?? false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    return { ...result, handled: result.response.type !== "ignored" };
  }
  const wrappers = () =>
    requiredFixtureValue(view.surface(), "apps/wrench/view.test.ts requires view.surface()")
      .childNodes[1].childNodes;
  /** The renderer reports this widget focused (a press on the designer
   *  focuses it; the window's Edit commands follow the focus). */
  const focus = (id: number) => {
    renderer.mounts[0].inputs.observeFocus({ id, focused: true });
  };
  focus(
    requiredFixtureValue(view.surface(), "apps/wrench/view.test.ts requires view.surface()").id,
  );
  return {
    focus,
    renderer,
    project,
    store,
    view,
    dispose,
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

test("Save hands the original callback Promise to the window retirement owner", async () => {
  let fail: (error: Error) => void = () => {
    throw new Error("Save completion was not initialized");
  };
  const completion = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  const s = setup(undefined, undefined, { onSave: () => completion });
  const retirement = environmentOf(s.view.root).retirement;
  const own = retirement.own.bind(retirement);
  const receipts: Promise<unknown>[] = [];
  retirement.own = (pending) => {
    receipts.push(pending);
    own(pending);
  };
  try {
    const command = s.view.root.command("wrench.save");
    if (!command) throw new Error("Save command was not installed");
    expect(command.run()).toBe(true);
    expect(receipts).toEqual([completion]);
    expect(receipts[0]).toBe(completion);
    const settled = retirement.settled();
    const failure = new Error("original save failure");
    fail(failure);
    let rejected: unknown;
    try {
      await settled;
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBe(failure);
  } finally {
    retirement.own = own;
    s.dispose();
  }
});

test("the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout", () => {
  const s = setup();
  expect(s.renderer.mounts).toHaveLength(1);
  const all = texts(s.view.root);
  // No menubar. The main toolbar holds only project-wide commands: Start,
  // End, Project Preferences and Make App, then search at the end.
  // Panels▾ ends the status bar, as in every dock app.
  // It is the window's toolbar slot, outside the content.
  const main = slotToolbar(s);
  expect(descendants(s.view.root)).not.toContain(main);
  const shown = (bar: WidgetNode) =>
    descendants(bar)
      .filter((n) => n.kind === "button" && !hiddenIn(n, bar))
      .map((n) => n.state.semantics.label ?? n.state.content.text);
  // The debugger's buttons stay, dimmed, outside a run.
  expect(shown(main)).toEqual([
    "Start",
    "End",
    "Project Preferences",
    "Break",
    "Step Into",
    "Step Over",
    "Step Out",
    "Apply Code Changes",
    "Make App…",
  ]);
  expect(main.childNodes.slice(0, 4).map((node) => node.state.semantics.label)).toEqual([
    "Start",
    "End",
    "Run target",
    "Project Preferences",
  ]);
  // The search field is the toolbar's last child: pinned past the Spacer.
  const field = requiredFixtureValue(
    main.childNodes.at(-1),
    "the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires main.childNodes.at(-1)",
  );
  expect(
    descendants(field).some((d) => d.state.semantics.label === "Search  (> for commands)"),
  ).toBe(true);
  expect(main.childNodes.at(-2)).toBeInstanceOf(Spacer);
  const status = requiredFixtureValue(
    descendants(s.view.root).find((n) => n instanceof StatusBar),
    "the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires descendants(s.view.root).find((n) => n instanceof StatusBar)",
  );
  const statusButtons = descendants(status).filter((n) => n.kind === "button");
  expect(statusButtons.at(-1)?.state.semantics.label).toBe("Panels");
  expect(statusButtons.at(-1)?.state.semantics.hasPopup).toBe("menu");
  const tips = descendants(s.view.root)
    .filter((n) => n.kind === "button")
    .map((n) => n.state.content.tooltip)
    .filter(Boolean);
  for (const tip of ["Undo", "Redo", "History", "Cut", "Copy", "Paste", "Print…", "Options"])
    expect(
      tips.some(
        (t) =>
          t === tip ||
          requiredFixtureValue(
            t,
            "the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires t",
          ).startsWith(`${tip} (`),
      ),
    ).toBe(false);
  // The Design tab carries its own toolbar: commands without a standard key.
  const designer = requiredFixtureValue(
    descendants(s.view.root).find(
      (n) => n.state.semantics.role === "toolbar" && n.state.semantics.label === "Designer",
    ),
    'the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires descendants(s.view.root).find( (n) => n.state.semantics.role === "toolbar" && n.state.semantics.labe',
  );
  expect(shown(designer)).toEqual([
    "Tab Order",
    "Show Bindings",
    "View Code",
    "Order",
    "Align",
    "Make Same Size",
    "Spacing",
    "Center in Window",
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
    "Center in Window",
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
  const cells = descendants(
    requiredFixtureValue(
      palette,
      "the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires palette",
    ),
  ).filter((n) => n.state.semantics.role === "button");
  expect(
    rowsOf((palette as ToolPalette).viewMenu())
      .slice(0, 2)
      .map((item) => [item.getText(), item.getIndicator()]),
  ).toEqual([
    ["Icons", "radio"],
    ["List", "radio"],
  ]);
  expect(cells.map((n) => n.state.semantics.label)).toEqual<unknown>(
    expect.arrayContaining(["Pointer", "Text", "Button"]),
  );
  expect(cells[0].state.semantics.pressed).toBe(true);
  expect(all).toContain("Toolbox");
  expect(all).toContain("Window1 [Design]");
  expect(all).toContain("Window1 — 480 × 320");
  const surface = requiredFixtureValue(
    s.view.surface(),
    "the IDE shell retains a toolbar (no menubar), the Toolbox panel, the design tab, and the status readout requires s.view.surface()",
  );
  expect(surface.state.layout.width).toEqual({ unit: "px", value: 480 });
  expect(surface.state.layout.height).toEqual({ unit: "px", value: 320 });
  s.dispose();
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
  expect(s.store.selection.get()).toEqual([button.id]);
  expect(texts(s.view.root)).toContain("button1 — 40, 60 × 100 × 30");
  // The wrapper hosts a real Button widget carrying the caption.
  expect(s.wrappers()).toHaveLength(1);
  const buttonNode = descendants(s.wrappers()[0]).find((n) => n.kind === "button");
  expect(buttonNode?.state.content.text).toBe("button1");
  expect(s.wrappers()[0].state.semantics.inert).toBe(true);

  s.store.armCreate("Text");
  s.pointer("down", 200, 100);
  s.pointer("move", 290, 150);
  s.pointer("up", 290, 150);
  const label = s.store.doc.get().controls[1];
  expect(label).toMatchObject({ name: "text1", x: 200, y: 100, width: 90, height: 50 });
  expect(s.wrappers()).toHaveLength(2);
  s.dispose();
});

test("move, resize, and the form's Artboard handle commit one change each and keep the widget alive", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const wrapper = s.wrappers()[0];
  const id = s.store.doc.get().controls[0].id;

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
  const corner = requiredFixtureValue(
    descendants(s.view.root).find((n) => n.state.content.tooltip === "Resize"),
    'move, resize, and the form\'s Artboard handle commit one change each and keep the widget alive requires descendants(s.view.root).find((n) => n.state.content.tooltip === "Resize")',
  );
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
  expect(
    requiredFixtureValue(
      s.view.surface(),
      "move, resize, and the form's Artboard handle commit one change each and keep the widget alive requires s.view.surface()",
    ).state.layout.width,
  ).toEqual({ unit: "px", value: 530 });
  expect(s.store.formSize.get()).toEqual({ width: 480, height: 320 });
  handle("up", 533, 389);
  expect(s.store.formSize.get()).toEqual({ width: 530, height: 390 });
  s.store.history.undo();
  expect(s.store.formSize.get()).toEqual({ width: 480, height: 320 });
  s.store.history.redo();
  expect(
    requiredFixtureValue(
      s.view.surface(),
      "move, resize, and the form's Artboard handle commit one change each and keep the widget alive requires s.view.surface()",
    ).state.layout.width,
  ).toEqual({ unit: "px", value: 530 });
  s.store.selection.set([]);
  expect(texts(s.view.root)).toContain("Window1 — 530 × 390");
  s.dispose();
});

test("Delete from a panel that does not handle it leaves the designer's selection alone", () => {
  const s = setup();
  s.store.armCreate("Text");
  s.pointer("down", 20, 20);
  s.pointer("up", 20, 20);
  expect(s.store.doc.get().controls).toHaveLength(1);
  expect(s.store.selected.get()).toHaveLength(1);
  // The Project Explorer with its Forms folder picked: Delete and Backspace
  // are not its keys there, so they reach the window, whose Delete is the
  // designer's only while the designer (or nothing) has the focus.
  const explorer = requiredFixtureValue(
    descendants(s.view.root).find(
      (node) => node.kind === "tree" && node.state.semantics.label === "Project Explorer",
    ),
    'Delete from a panel that does not handle it leaves the designer\'s selection alone requires descendants(s.view.root).find( (node) => node.kind === "tree" && node.state.semantics.label === "Pro',
  );
  const pickForms = () =>
    s.renderer.emit({
      type: "press",
      id: requiredFixtureValue(
        explorer.childNodes.find((row) => row.state.semantics.label === "Windows"),
        'Delete from a panel that does not handle it leaves the designer\'s selection alone requires explorer.childNodes.find((row) => row.state.semantics.label === "Windows")',
      ).id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  for (const key of ["Delete", "Backspace"]) {
    pickForms();
    s.focus(explorer.id);
    expect(
      requiredFixtureValue(
        s.view.root.command("wrench.delete"),
        'Delete from a panel that does not handle it leaves the designer\'s selection alone requires s.view.root.command("wrench.delete")',
      ).isEnabled(),
    ).toBe(false);
    s.key(key);
    expect({ key, controls: s.store.doc.get().controls.length }).toEqual({ key, controls: 1 });
  }
  expect(s.calls.filter((call) => call.startsWith("remove:"))).toEqual([]);
  // The Outline lists the same selection: its right-click Delete stays on,
  // and its own Delete key deletes once.
  const name = s.store.doc.get().controls[0].name;
  const outline = requiredFixtureValue(
    descendants(s.view.root).find(
      (node) =>
        node.kind === "tree" && node.childNodes.some((row) => row.state.semantics.label === name),
    ),
    'Delete from a panel that does not handle it leaves the designer\'s selection alone requires descendants(s.view.root).find( (node) => node.kind === "tree" && node.childNodes.some((row) => row.s',
  );
  expect(outline).toBeDefined();
  s.focus(outline.id);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.delete"),
      'Delete from a panel that does not handle it leaves the designer\'s selection alone requires s.view.root.command("wrench.delete")',
    ).isEnabled(),
  ).toBe(true);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.duplicate"),
      'Delete from a panel that does not handle it leaves the designer\'s selection alone requires s.view.root.command("wrench.duplicate")',
    ).isEnabled(),
  ).toBe(true);
  // Back on the designer, Delete deletes.
  s.focus(
    requiredFixtureValue(
      s.view.surface(),
      "Delete from a panel that does not handle it leaves the designer's selection alone requires s.view.surface()",
    ).id,
  );
  expect(s.key("Delete").handled).toBe(true);
  expect(s.store.doc.get().controls).toHaveLength(0);
  s.dispose();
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
  s.dispose();
});

test("dispose empties the window and leaves the frame mounted", () => {
  const s = setup();
  s.dispose();
  expect(s.view.root.lifecycle).toBe("mounted");
  expect(s.view.root.childNodes).toHaveLength(0);
});

// ── F2: Properties panel, grid edits → history, type-to-edit, key gating ──

import { Input, Select, Spacer, StatusBar, TextArea } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";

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
  expect(descendants(s.view.root).some((n) => n instanceof Select && n.getValue() === "")).toBe(
    true,
  );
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
    "The text in the window's title bar at run time (`this.title` in code).",
  );
  s.dispose();
});

test("a grid edit previews live, commits one undo step, and a bad name is rejected", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const caption = requiredFixtureValue(
    gridEditor(s, "Text"),
    'a grid edit previews live, commits one undo step, and a bad name is rejected requires gridEditor(s, "Text")',
  );
  s.renderer.emit({ type: "focus", id: caption.id, focused: true });
  s.renderer.emit({ type: "input", id: caption.id, value: "G" });
  s.renderer.emit({ type: "input", id: caption.id, value: "Go" });
  // The retained Button under the design surface follows the preview.
  const button = descendants(s.wrappers()[0]).find((n) => n.kind === "button");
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
  s.store.selection.set([s.store.doc.get().controls[0].id]);
  const name = requiredFixtureValue(
    gridEditor(s, "(Name)"),
    'a grid edit previews live, commits one undo step, and a bad name is rejected requires gridEditor(s, "(Name)")',
  );
  commitText(s.renderer, name.id, "bad name");
  expect(s.store.doc.get().controls[0]?.name).toBe("button1");
  expect((name as Input).getValue()).toBe("button1");
  expect(s.calls).toEqual([
    "rejected:Control and command names start with a lowercase letter and use only letters, digits, and underscores (not ending in one).",
  ]);
  s.dispose();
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
  // With focus in a text field nothing reaches the designer: the field
  // keeps its editing keys (⌘A, ⌘Z) and plain keys.
  s.focus(
    requiredFixtureValue(
      gridEditor(s, "Text"),
      'type-to-edit starts Caption; further input commits without reaching the designer requires gridEditor(s, "Text")',
    ).id,
  );
  expect(s.key("Delete", { inText: true }).handled).toBe(false);
  expect(s.key("a", { meta: true, inText: true }).handled).toBe(false);
  expect(s.key("z", { meta: true, inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls).toHaveLength(1);
  // Continue the edit (the field's focus came after its typed "G" here, so
  // the commit is a further edit), then use the designer's undo chord.
  const caption = requiredFixtureValue(
    gridEditor(s, "Text"),
    'type-to-edit starts Caption; further input commits without reaching the designer requires gridEditor(s, "Text")',
  );
  s.renderer.emit({ type: "focus", id: caption.id, focused: true });
  s.renderer.emit({ type: "input", id: caption.id, value: "Go" });
  enterText(s.renderer, caption.id);
  s.renderer.emit({ type: "focus", id: caption.id, focused: false });
  s.focus(
    requiredFixtureValue(
      s.view.surface(),
      "type-to-edit starts Caption; further input commits without reaching the designer requires s.view.surface()",
    ).id,
  );
  expect(s.key("z", { meta: true }).handled).toBe(true);
  expect(s.store.doc.get().controls[0]?.props.text).toBe("button1");
  s.dispose();
});

/** The window's frame: the content and the toolbar slot above it. */
const frameOf = (s: ReturnType<typeof setup>): WidgetNode => windowFrameNode(s.view.root);
/** The Toolbar the window's toolbar slot shows (the frame's WindowToolbar
 *  child; there is no public accessor for it). */
function slotToolbar(s: ReturnType<typeof setup>): WidgetNode {
  const slot = requiredFixtureValue(
    frameOf(s).childNodes.find((n) => n.constructor.name === "WindowToolbar"),
    'apps/wrench/view.test.ts requires frameOf(s).childNodes.find((n) => n.constructor.name === "WindowToolbar")',
  );
  return requiredFixtureValue(
    descendants(slot).find((n) => n.state.semantics.role === "toolbar"),
    'apps/wrench/view.test.ts requires descendants(slot).find((n) => n.state.semantics.role === "toolbar")',
  );
}

function pressOf(s: ReturnType<typeof setup>) {
  const button = (label: string) =>
    requiredFixtureValue(
      descendants(frameOf(s)).find((n) => n.kind === "button" && n.state.semantics.label === label),
      'apps/wrench/view.test.ts requires descendants(frameOf(s)).find((n) => n.kind === "button" && n.state.semantics.label === label)',
    );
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
  const properties = () =>
    requiredFixtureValue(
      rows().find((row) => row.getText() === "Properties"),
      'Panels▾ lists every panel, checked while it is open requires rows().find((row) => row.getText() === "Properties")',
    );
  expect(labels(rows())).toEqual<unknown>(
    expect.arrayContaining(["Project", "Toolbox", "Outline", "Properties", "Commands"]),
  );
  // The row is the panel's View command's: a check mark while it is open.
  expect(s.view.dock.isPanelVisible("properties")).toBe(true);
  expect(properties().isChecked()).toBe(true);
  properties().click();
  expect(s.view.dock.isPanelVisible("properties")).toBe(false);
  expect(properties().isChecked()).toBe(false);
  s.dispose();
});

test("the designer's menus: right-click has the clipboard, Order and Format; the toolbar groups Format", () => {
  return fixturePromise(() => {
    const s = setup();
    const { button, press } = pressOf(s);
    for (const x of [20, 150]) {
      s.store.armCreate("Button");
      s.pointer("down", x, 20 + x / 10);
      s.pointer("up", x, 20 + x / 10);
    }
    const ids = s.store.doc.get().controls.map((c) => c.id);
    s.store.selection.set([ids[1], ids[0]]);
    // Align▾ is a menu of the Align rows, enabled as the Format menu's are.
    const rows = rowsOf(
      requiredFixtureValue(
        (button("Align") as Button).getMenu(),
        'the designer\'s menus: right-click has the clipboard, Order and Format; the toolbar groups Format requires (button("Align") as Button).getMenu()',
      ),
    );
    expect(rows[0].getText()).toBe("Lefts");
    expect(rows[0].isEnabled()).toBe(true);
    rows[0].click();
    expect(s.store.doc.get().controls.map((c) => c.x)).toEqual([150, 150]);
    press("Lock Controls");
    expect(button("Lock Controls").state.semantics.pressed).toBe(true);
    press("Lock Controls");
    // The designer's right-click rows carry their keys.
    const menu = s.view.designerMenuItems();
    expect(labels(menu)).toEqual([
      "Cut",
      "Copy",
      "Paste",
      "Duplicate",
      "Delete",
      "Select All",
      "—",
      "Wrap in Horizontal Box",
      "Wrap in Vertical Box",
      "—",
      "Order",
      "State Looks",
      "Align",
      "Make Same Size",
      "Horizontal Spacing",
      "Vertical Spacing",
      "Center in Window",
      "—",
      "Lock Controls",
      "—",
      "Tab Order",
      "View Code",
      "Make UserControl…",
      "Properties",
    ]);
    expect([menu[1].getShortcutHint(), menu[1].isEnabled()]).toEqual(["Ctrl+C", true]);
    menu[1].click();
    s.view.designerMenuItems()[2].click();
    expect(s.store.doc.get().controls).toHaveLength(4);
    s.store.selection.set([ids[0]]);
    expect(s.key("ArrowRight").handled).toBe(true);
    expect(s.store.doc.get().controls[0].x).toBe(160);
    expect(s.key("ArrowRight", { inText: true }).handled).toBe(false);
    // Format ▸ Align is a command whose rows are its children.
    const align = requiredFixtureValue(
      s.view.root.command("wrench.format-align"),
      'the designer\'s menus: right-click has the clipboard, Order and Format; the toolbar groups Format requires s.view.root.command("wrench.format-align")',
    );
    expect(align.getChildren().map((c) => c.getLabel())[0]).toBe("Lefts");
    // Format ▸ State Looks: a toggle command per state for the selection.
    const hover = requiredFixtureValue(
      s.view.root.command("wrench.state-look-hover"),
      'the designer\'s menus: right-click has the clipboard, Order and Format; the toolbar groups Format requires s.view.root.command("wrench.state-look-hover")',
    );
    expect([hover.getLabel(), hover.getGroup(), hover.isChecked()]).toEqual([
      "Hover",
      "Format ▸ State Looks",
      false,
    ]);
    hover.run();
    expect(hover.isChecked()).toBe(true);
    s.dispose();
  });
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
    requiredFixtureValue(
      descendants(s.wrappers()[index]).find((n) => n.kind === "button"),
      'the State picker previews a state on the selected controls\' design widgets requires descendants(s.wrappers()[index]).find((n) => n.kind === "button")',
    );
  const previews = () => [0, 1].map((i) => widgetOf(i).state.paint.previewState);
  s.store.selection.set([a]);
  expect(previews()).toEqual([undefined, undefined]);
  // The picker lists the five states, Normal checked.
  const rows = rowsOf(
    requiredFixtureValue(
      stateButton(s, "State: Normal").getMenu(),
      'the State picker previews a state on the selected controls\' design widgets requires stateButton(s, "State: Normal").getMenu()',
    ),
  );
  expect(rows.map((row) => row.getText())).toEqual([
    "Normal",
    "Hover",
    "Pressed",
    "Selected",
    "Focused",
  ]);
  expect(rows.map((row) => row.isChecked())).toEqual([true, false, false, false, false]);
  // Selected: the selected control shows it, the other stays as it is.
  rows[3].click();
  expect(previews()).toEqual(["selected", undefined]);
  expect(stateButton(s, "State: Selected")).toBeDefined();
  // The flag follows the selection.
  s.store.selection.set([b]);
  expect(previews()).toEqual([undefined, "selected"]);
  s.store.selection.set([a, b]);
  expect(previews()).toEqual(["selected", "selected"]);
  // Normal puts every widget back.
  rowsOf(
    requiredFixtureValue(
      stateButton(s, "State: Selected").getMenu(),
      'the State picker previews a state on the selected controls\' design widgets requires stateButton(s, "State: Selected").getMenu()',
    ),
  )[0].click();
  expect(previews()).toEqual([undefined, undefined]);
  s.dispose();
});

test("a control's stored state look reaches its design widget; editing a state row picks that state", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const widget = () =>
    requiredFixtureValue(
      descendants(s.wrappers()[0]).find((n) => n.kind === "button"),
      'a control\'s stored state look reaches its design widget; editing a state row picks that state requires descendants(s.wrappers()[0]).find((n) => n.kind === "button")',
    );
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
  s.dispose();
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
  s.dispose();
});

test("Start and End lead the toolbar; the debugger is dimmed outside a run", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  expect(button("Start").state.content.tooltip).toBe("Start (F5)");
  expect(button("Start").state.control.enabled).not.toBe(false);
  expect(button("End").state.control.enabled).toBe(false);
  // Shown, and greyed out as the palette shows them: Break, Step Out and
  // Apply Code Changes do nothing in design. (Step Into and Step Over start
  // the program stopped at its first line, so they stay enabled.)
  for (const label of ["Break", "Step Out", "Apply Code Changes"]) {
    expect(button(label).state.layout.hidden).not.toBe(true);
    expect(button(label).state.control.enabled).toBe(false);
  }
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.debug-break"),
      'Start and End lead the toolbar; the debugger is dimmed outside a run requires s.view.root.command("wrench.debug-break")',
    ).isEnabled(),
  ).toBe(false);
  for (const label of ["Step Into", "Step Over"])
    expect(button(label).state.control.enabled).not.toBe(false);
  // F5 runs once: the command, not also a key handler.
  s.key("F5");
  expect(s.calls.filter((call) => call === "run")).toEqual(["run"]);
  s.runState.set("running");
  expect(button("Start").state.control.enabled).toBe(false);
  expect(button("End").state.control.enabled).not.toBe(false);
  expect(button("Break").state.control.enabled).not.toBe(false);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.debug-break"),
      'Start and End lead the toolbar; the debugger is dimmed outside a run requires s.view.root.command("wrench.debug-break")',
    ).isEnabled(),
  ).toBe(true);
  for (const label of ["Step Into", "Step Over", "Step Out"])
    expect(button(label).state.control.enabled).toBe(false);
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
  s.dispose();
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
  s.dispose();
});

test("the toolbar target picker follows project edits and directs Start and Step Into", () => {
  const s = setup();
  const picker = requiredFixtureValue(
    descendants(frameOf(s)).find(
      (node): node is Select =>
        node instanceof Select && node.state.semantics.label === "Run target",
    ),
    "the toolbar target picker follows project edits and directs Start and Step Into requires descendants(frameOf(s)).find( (node): node is Select => node instanceof Select && node.state.semanti",
  );
  expect(picker.getEntries()).toEqual([
    { value: "", label: "Default" },
    { value: "window-app", label: "Window App (Window)" },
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
  for (const label of ["Start", "Make App…", "Step Into", "Step Over"])
    expect(
      descendants(frameOf(s)).find(
        (node) => node.kind === "button" && node.state.semantics.label === label,
      )?.state.control.enabled,
    ).toBe(false);
  // F8 with nothing to run does nothing, and its commands say so.
  s.key("F8");
  expect(s.calls).toHaveLength(callsBefore);
  for (const id of ["wrench.debug-step-into", "wrench.debug-step-over"])
    expect(
      requiredFixtureValue(
        s.view.root.command(id),
        "the toolbar target picker follows project edits and directs Start and Step Into requires s.view.root.command(id)",
      ).isEnabled(),
    ).toBe(false);
  s.dispose();
});

test("Project Preferences opens a document tab and clears the form inspector", () => {
  return fixturePromise(() => {
    const s = setup();
    const { press } = pressOf(s);
    press("Project Preferences");
    expect(s.project.activeTab.get()).toBe("preferences:project");
    expect(s.project.tabs.get().filter((tab) => tab.kind === "preferences")).toHaveLength(1);
    press("Project Preferences");
    expect(s.project.tabs.get().filter((tab) => tab.kind === "preferences")).toHaveLength(1);
    expect(texts(s.view.root)).toContain("Select a Window Designer tab to inspect its properties.");
    s.dispose();
  });
});

test("the run state reads Running, then where the program paused", () => {
  const s = setup();
  const state = () =>
    descendants(frameOf(s)).find(
      (n) =>
        n instanceof Button &&
        n.state.content.text !== undefined &&
        /^(Running|Paused|Starting)/.test(n.state.content.text ?? ""),
    );
  expect(state()).toBeUndefined();
  s.runState.set("running");
  expect(
    requiredFixtureValue(
      state(),
      "the run state reads Running, then where the program paused requires state()",
    ).state.content.text,
  ).toBe("Running");
  expect(
    requiredFixtureValue(
      state(),
      "the run state reads Running, then where the program paused requires state()",
    ).state.layout.hidden,
  ).not.toBe(true);
  s.pause.set({ reason: "pause", unit: "f_1", line: 2, frames: [], globals: [] });
  expect(
    requiredFixtureValue(
      state(),
      "the run state reads Running, then where the program paused requires state()",
    ).state.content.text,
  ).toBe("Paused at Window1:2");
  // It is the only word on break mode: no banner under the toolbar.
  expect(texts(s.view.root).some((t) => t.startsWith("Break mode"))).toBe(false);
  // A click shows that line (the Code tab needs a real editor: checked in
  // the browser).
  expect(
    requiredFixtureValue(
      state(),
      "the run state reads Running, then where the program paused requires state()",
    ).state.content.tooltip,
  ).toBe("Show the line the program stopped at");
  s.runState.set("ended");
  s.pause.set(null);
  expect(state()).toBeUndefined();
  s.dispose();
});

test("the Project Add menu creates units; Make App stays in the main toolbar", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  press("Make App…");
  expect(s.calls).toContain("make-app");
  const add = button("Add") as Button;
  expect(add.state.semantics.hasPopup).toBe("menu");
  const rows = rowsOf(
    requiredFixtureValue(
      add.getMenu(),
      "the Project Add menu creates units; Make App stays in the main toolbar requires add.getMenu()",
    ),
  );
  expect(labels(rows)).toEqual([
    "Window",
    "Module",
    "Test",
    "UserControl",
    "Record",
    "Resource…",
    "Help Document",
  ]);
  const forms = s.project.project.get().forms.length;
  requiredFixtureValue(
    rows.find((row) => row.getText() === "Window"),
    'the Project Add menu creates units; Make App stays in the main toolbar requires rows.find((row) => row.getText() === "Window")',
  ).click();
  const modules = s.project.project.get().modules.length;
  requiredFixtureValue(
    rows.find((row) => row.getText() === "Module"),
    'the Project Add menu creates units; Make App stays in the main toolbar requires rows.find((row) => row.getText() === "Module")',
  ).click();
  requiredFixtureValue(
    rows.find((row) => row.getText() === "Help Document"),
    'the Project Add menu creates units; Make App stays in the main toolbar requires rows.find((row) => row.getText() === "Help Document")',
  ).click();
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
    expect(button("Make App…").state.control.enabled).toBe(false);
    s.dispose();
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
  // Start is Continue in break mode: its label and tooltip follow.
  expect(button("Continue").state.content.tooltip).toBe("Continue (F5)");
  expect(button("Step Into").state.control.enabled).not.toBe(false);
  s.key("F8");
  expect(s.calls).toContain("resume:stepInto");
  s.dispose();
});

test("Apply Code Changes is enabled only for an unapplied code edit while running", () => {
  const s = setup();
  const { button, press } = pressOf(s);
  const enabled = () => button("Apply Code Changes").state.control.enabled !== false;
  expect(enabled()).toBe(false);
  s.project.running.set(true);
  s.runState.set("running");
  const applied = () => new Map([["f_1", s.store.code.get()]]);
  s.appliedCode.set(applied());
  expect(enabled()).toBe(false);
  // Code stays editable while running; the form does not.
  s.store.setCode(`${s.store.code.get()}\n// edited`);
  expect(s.store.code.get()).toEndWith("// edited");
  expect(enabled()).toBe(true);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.apply-code"),
      'Apply Code Changes is enabled only for an unapplied code edit while running requires s.view.root.command("wrench.apply-code")',
    ).isEnabled(),
  ).toBe(true);
  press("Apply Code Changes");
  expect(s.calls).toContain("apply");
  s.appliedCode.set(applied());
  expect(enabled()).toBe(false);
  s.dispose();
});

test("the Properties panel goes inert and dim while the program runs, and back on End", () => {
  const s = setup();
  const panel = requiredFixtureValue(
    descendants(s.view.root).find(
      (n) => n.state.semantics.label === "Properties" && n.childNodes.includes(s.view.grid),
    ),
    'the Properties panel goes inert and dim while the program runs, and back on End requires descendants(s.view.root).find( (n) => n.state.semantics.label === "Properties" && n.childNodes.inclu',
  );
  expect(panel.state.semantics.inert).not.toBe(true);
  expect(panel.state.paint.opacity).toBe(1);
  s.runState.set("running");
  expect(panel.state.semantics.inert).toBe(true);
  expect(panel.state.paint.opacity).toBe(0.5);
  s.runState.set("ended");
  expect(panel.state.semantics.inert).not.toBe(true);
  expect(panel.state.paint.opacity).toBe(1);
  s.dispose();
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
  s.dispose();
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
  s.dispose();
});

test("in front of a Code tab the Outline lists the file's classes and members", () => {
  const s = setup();
  s.store.setCode("class Form1 is Window {\n  total(a, b) {\n    return a + b\n  }\n}\n");
  const codeOutline = () =>
    requiredFixtureValue(
      descendants(s.view.root).find((n) => n.state.semantics.label === "Code Outline"),
      'in front of a Code tab the Outline lists the file\'s classes and members requires descendants(s.view.root).find((n) => n.state.semantics.label === "Code Outline")',
    );
  const shown = (n: WidgetNode | undefined): boolean =>
    !!n && n.state.layout.hidden !== true && (!n.parent || shown(n.parent));
  expect(shown(codeOutline())).toBe(false);
  s.key("F7");
  expect(shown(codeOutline())).toBe(true);
  expect(texts(codeOutline())).toEqual<unknown>(expect.arrayContaining(["Form1", "total(a, b)"]));
  s.dispose();
});

test("a press on a docked panel leaves the panels on the editor window's tab; a press in the documents takes them back", () => {
  const s = setup();
  const form = s.project.addForm();
  s.project.openDesign(form);
  s.project.moveTabToWindow(`design:${form}`, "editor1");
  expect(s.project.frontWindow.get()).toBe("editor1");
  const root = s.view.root;
  const nameRow = requiredFixtureValue(
    descendants(root).find((node) => node.state.content.text === "(Name)"),
    'a press on a docked panel leaves the panels on the editor window\'s tab; a press in the documents takes them back requires descendants(root).find((node) => node.state.content.text === "(Name)")',
  );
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
  const tabRow = requiredFixtureValue(
    descendants(root).find((node) => node.state.content.text === "Window1 [Design]"),
    'a press on a docked panel leaves the panels on the editor window\'s tab; a press in the documents takes them back requires descendants(root).find((node) => node.state.content.text === "Window1 [Design]")',
  );
  press(tabRow.id);
  expect(s.project.frontWindow.get()).toBe("main");
});

test("a tab's title follows a rename after the tab list has changed", () => {
  const s = setup();
  const form = s.project.addForm();
  s.project.openDesign(form);
  const other = s.project.addForm();
  s.project.openDesign(other);
  expect(
    requiredFixtureValue(
      s.project.storeOf(form),
      "a tab's title follows a rename after the tab list has changed requires s.project.storeOf(form)",
    ).renameObject("", "Main"),
  ).toBeNull();
  expect(texts(s.view.root)).toContain("Main [Design]");
});

test("Bindings panel follows the active form and edits to its bindings", () => {
  const s = setup();
  s.view.dock.show("bindings").activatePanel("bindings");
  expect(labels(rowsOf(s.view.dock.viewMenuItems()))).toContain("Bindings");
  expect(texts(s.view.root)).toContain("Window1 · No bindings.");
  s.store.armCreate("Text");
  s.pointer("down", 20, 30);
  s.pointer("up", 20, 30);
  const control = s.store.doc.get().controls[0];
  s.store.selectOnly(control.id);
  expect(s.store.bindFormula("text", '"Hello"', false)).toBeNull();
  expect(texts(s.view.root)).toContain("Window1 · 1 binding");
  const other = s.project.addForm();
  s.project.openDesign(other);
  expect(texts(s.view.root)).toContain("Window2 · No bindings.");
  s.project.openDesign("f_1");
  expect(texts(s.view.root)).toContain("Window1 · 1 binding");
  s.store.selectOnly(control.id);
  s.store.unbind("text");
  expect(texts(s.view.root)).toContain("Window1 · No bindings.");
  s.dispose();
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
  s.dispose();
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
  expect(noLine[2].isEnabled()).toBe(false);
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

test("every former titlebar row is a command", () => {
  const s = setup();
  const ids = s.view.root.commands().map((c) => c.id);
  for (const id of [
    "wrench.run",
    "wrench.end",
    "wrench.restart",
    "wrench.run-tests",
    "wrench.run-tests-in-file",
    "wrench.add-form",
    "wrench.add-module",
    "wrench.add-test",
    "wrench.commands-editor",
    "wrench.form-toolbar",
    "wrench.project-preferences",
    "wrench.make-app",
    "wrench.options",
    "wrench.print",
    "wrench.print-setup",
    "wrench.share",
    "wrench.help",
    // What the Edit, Code, Debug, Format and View submenus held.
    "edit.cut",
    "edit.copy",
    "edit.paste",
    "edit.select-all",
    "wrench.duplicate",
    "wrench.delete",
    "wrench.bring-front",
    "wrench.send-back",
    "wrench.go-to-definition",
    "wrench.last-position",
    "wrench.find-references",
    "wrench.rename-symbol",
    "wrench.next-problem",
    "wrench.previous-problem",
    "wrench.problems",
    "code.code-actions",
    "code.format-document",
    "code.format-selection",
    "code.go-to-file-symbol",
    "code.go-to-symbol",
    "wrench.find",
    "wrench.bookmarks",
    "wrench.debug-break",
    "wrench.debug-step-into",
    "wrench.debug-step-over",
    "wrench.debug-step-out",
    "wrench.debug-run-to-cursor",
    "wrench.debug-set-next",
    "wrench.debug-toggle-breakpoint",
    "wrench.debug-clear-breakpoints",
    "wrench.debug-quick-watch",
    "wrench.apply-code",
    "wrench.format-align",
    "wrench.format-size",
    "wrench.format-hspace",
    "wrench.format-vspace",
    "wrench.format-center",
    "wrench.format-lock",
    "wrench.view-code",
    "wrench.view-object",
    "wrench.tab-order",
    "wrench.show-bindings",
    "wrench.split-right",
    "wrench.panels",
  ])
    expect([id, ids.includes(id)]).toEqual([id, true]);
  // Each wrench command is filed under one of Wrench's groups (but the
  // title list's group submenus, which have none).
  const groups = new Set(
    s.view.root
      .commands()
      .filter((c) => c.id.startsWith("wrench.") && !c.id.startsWith("wrench.menu-"))
      .map((c) => c.getGroup().split(" ▸ ")[0]),
  );
  expect([...groups].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
    "Code",
    "Debug",
    "Edit",
    "Format",
    "Help",
    "Project",
    "Run",
    "View",
  ]);
  // The labels follow state: Start is Continue in break mode, YoreLink…
  // Stop YoreLink while sharing.
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.run"),
      'every former titlebar row is a command requires s.view.root.command("wrench.run")',
    ).getLabel(),
  ).toBe("Start");
  requiredFixtureValue(
    s.view.root.command("wrench.share"),
    'every former titlebar row is a command requires s.view.root.command("wrench.share")',
  ).run();
  expect(s.calls).toContain("share");
  s.dispose();
});

test("Form Toolbar… is there once the form has commands, and a running program greys it", () => {
  const s = setup();
  const command = requiredFixtureValue(
    s.view.root.command("wrench.form-toolbar"),
    'Form Toolbar… is there once the form has commands, and a running program greys it requires s.view.root.command("wrench.form-toolbar")',
  );
  expect(command.getLabel()).toBe("Window Toolbar…");
  expect(command.isEnabled()).toBe(s.store.commands.get().length > 0);
  s.store.addCommand(null, 0);
  expect(command.isEnabled()).toBe(true);
  s.runState.set("running");
  expect(command.isEnabled()).toBe(false);
  s.runState.set("idle");
  s.dispose();
});

test("the title list matches", () => {
  const s = setup();
  expect(s.view.root.getTitleCommands()).toEqual([
    "wrench.run",
    "wrench.end",
    "wrench.restart",
    "separator",
    "wrench.run-tests",
    "wrench.run-tests-in-file",
    "separator",
    "wrench.add-form",
    "wrench.add-module",
    "wrench.add-test",
    "wrench.commands-editor",
    "wrench.form-toolbar",
    "wrench.project-preferences",
    "wrench.make-app",
    "separator",
    "wrench.menu-edit",
    "wrench.menu-code",
    "wrench.menu-debug",
    "wrench.menu-format",
    "wrench.menu-view",
    "separator",
    "wrench.options",
    "wrench.print",
    "wrench.print-setup",
    "wrench.share",
    "wrench.help",
  ]);
  s.dispose();
});

test("Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸ list their group's commands, found once", () => {
  const s = setup();
  const rows = (id: string) => {
    const submenu = requiredFixtureValue(
      s.view.root.command(id),
      "Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸ list their group's commands, found once requires s.view.root.command(id)",
    ).getSubmenu() as Menu;
    menuOpening(submenu);
    return submenu.items();
  };
  const texts = (items: readonly Menu[]) =>
    items.filter((row) => !row.isSeparator()).map((row) => row.getText());
  const edit = texts(rows("wrench.menu-edit"));
  for (const label of ["Undo", "Copy", "Duplicate", "Delete"]) expect(edit).toContain(label);
  expect(texts(rows("wrench.menu-debug"))).toContain("Step Into");
  expect(texts(rows("wrench.menu-view"))).toContain("Panels");
  // A sub-group is its own submenu: Format ▸ Order ▸ Bring to Front.
  const format = rows("wrench.menu-format");
  const order = requiredFixtureValue(
    format.find((row) => row.getText() === "Order"),
    'Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸ list their group\'s commands, found once requires format.find((row) => row.getText() === "Order")',
  );
  menuOpening(order);
  expect(texts(order.items())).toEqual(["Bring to Front", "Send to Back"]);
  expect(texts(format)).toContain("Lock Controls");
  // The menus are rows over the commands: a search finds Duplicate once.
  const hits = searchRows("duplicate", "everything", s.view.root).map((hit) => hit.label);
  expect(hits.filter((label) => label.endsWith("Duplicate"))).toEqual(["Duplicate"]);
  // They have no group, so the Edit page does not list Edit ▸ among the
  // Edit commands (or Debug ▸ among Debug's): each group's page is its
  // commands, once.
  const menus = ["Edit", "Code", "Debug", "Format", "View"].map((name) =>
    requiredFixtureValue(
      s.view.root.command(`wrench.menu-${name.toLowerCase()}`),
      "Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸ list their group's commands, found once requires s.view.root.command(`wrench.menu-${name.toLowerCase()}`)",
    ),
  );
  for (const menu of menus) expect(menu.getGroup()).toBe("");
  const sections = new Map<string, string[]>();
  for (const group of paletteGroups(s.view.root))
    sections.set(
      group.title,
      group.rows.flatMap((row) => (row.kind === "command" ? [row.command.id] : [])),
    );
  for (const name of ["Edit", "Code", "Debug", "Format", "View"]) {
    const ids = sections.get(name) ?? [];
    expect(ids.some((id) => id.startsWith("wrench.menu-"))).toBe(false);
    expect(new Set(ids).size).toBe(ids.length);
  }
  expect(sections.get("Debug")).toContain("wrench.debug-step-into");
  s.dispose();
});

test("the main toolbar is the window slot: its default, items and search last", () => {
  const s = setup();
  expect(s.view.root.toolbarEntries()).toEqual([
    "wrench.run",
    "wrench.end",
    "wrench.run-target",
    "wrench.project-preferences",
    "wrench.run-state",
    "separator",
    "wrench.debug-break",
    "wrench.debug-step-into",
    "wrench.debug-step-over",
    "wrench.debug-step-out",
    "wrench.apply-code",
    "separator",
    "wrench.make-app",
    "flexible-space",
    "wrench.search",
  ]);
  expect(s.view.root.toolbarEntries().at(-1)).toBe("wrench.search");
  expect(s.view.root.toolbarItems().map((item) => item.id)).toEqual([
    "wrench.run-target",
    "wrench.run-state",
    "wrench.search",
  ]);
  // Break is on the toolbar, dimmed until a program runs.
  expect(s.view.root.toolbarEntries()).toContain("wrench.debug-break");
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.debug-break"),
      'the main toolbar is the window slot: its default, items and search last requires s.view.root.command("wrench.debug-break")',
    ).isEnabled(),
  ).toBe(false);
  // Start's tooltip follows break mode.
  const { button } = pressOf(s);
  expect(button("Start").state.content.tooltip).toBe("Start (F5)");
  s.runState.set("running");
  s.pause.set({ reason: "pause", unit: "f_1", line: 2, frames: [], globals: [] });
  expect(button("Continue").state.content.tooltip).toBe("Continue (F5)");
  s.dispose();
});

const codeEditors = (s: ReturnType<typeof setup>) =>
  descendants(s.view.root).filter((n) => n.kind === "code-editor");

test("F5 runs wrench.run once", () => {
  const s = setup();
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.run"),
      'F5 runs wrench.run once requires s.view.root.command("wrench.run")',
    ).getShortcuts(),
  ).toEqual(["f5"]);
  expect(s.key("F5").handled).toBe(true);
  expect(s.calls.filter((c) => c === "run")).toEqual(["run"]);
  // From a Code tab's editor too: F5 is no typing key.
  const before = new Set(codeEditors(s));
  s.key("F7");
  const code = requiredFixtureValue(
    codeEditors(s).find((n) => !before.has(n)),
    "F5 runs wrench.run once requires codeEditors(s).find((n) => !before.has(n))",
  );
  expect(code).toBeDefined();
  s.focus(code.id);
  expect(s.key("F5", { inText: true }).handled).toBe(true);
  expect(s.calls.filter((c) => c === "run")).toEqual(["run", "run"]);
  s.dispose();
});

test("code.* act on the Code tab in front, never a hidden one", () => {
  const s = setup();
  const format = () =>
    requiredFixtureValue(
      s.view.root.command("code.format-document"),
      'code.* act on the Code tab in front, never a hidden one requires s.view.root.command("code.format-document")',
    );
  const before = new Set(codeEditors(s));
  s.key("F7");
  const code = requiredFixtureValue(
    codeEditors(s).find((n) => !before.has(n)),
    "code.* act on the Code tab in front, never a hidden one requires codeEditors(s).find((n) => !before.has(n))",
  );
  s.focus(code.id);
  expect(format().isEnabled()).toBe(true);
  // Back to the designer: the Code tab is hidden, and its commands rest.
  s.focus(
    requiredFixtureValue(
      s.view.surface(),
      "code.* act on the Code tab in front, never a hidden one requires s.view.surface()",
    ).id,
  );
  s.key("F7", { shift: true });
  expect(format().isEnabled()).toBe(false);
  expect(
    requiredFixtureValue(
      s.view.root.command("code.code-actions"),
      'code.* act on the Code tab in front, never a hidden one requires s.view.root.command("code.code-actions")',
    ).isEnabled(),
  ).toBe(false);
  s.dispose();
});

test("the designer's ⌘D, ⌘J and ⌘K stay with a focused text or code field", () => {
  const s = setup();
  s.store.armCreate("Button");
  s.pointer("down", 20, 30);
  s.pointer("up", 20, 30);
  expect(s.store.selected.get()).toHaveLength(1);
  const duplicate = () =>
    requiredFixtureValue(
      s.view.root.command("wrench.duplicate"),
      'the designer\'s ⌘D, ⌘J and ⌘K stay with a focused text or code field requires s.view.root.command("wrench.duplicate")',
    );
  expect(duplicate().isEnabled()).toBe(true);
  // The Immediate prompt has the focus: ⌘D is its own.
  s.view.dock.show("immediate");
  s.focus(codeEditors(s)[0].id);
  expect(duplicate().isEnabled()).toBe(false);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.bring-front"),
      'the designer\'s ⌘D, ⌘J and ⌘K stay with a focused text or code field requires s.view.root.command("wrench.bring-front")',
    ).isEnabled(),
  ).toBe(false);
  expect(s.key("d", { meta: true, inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls).toHaveLength(1);
  // Back on the designer it duplicates.
  s.focus(
    requiredFixtureValue(
      s.view.surface(),
      "the designer's ⌘D, ⌘J and ⌘K stay with a focused text or code field requires s.view.surface()",
    ).id,
  );
  expect(s.key("d", { meta: true }).handled).toBe(true);
  expect(s.store.doc.get().controls).toHaveLength(2);
  // Delete needs a selection.
  s.store.selection.set([]);
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.delete"),
      'the designer\'s ⌘D, ⌘J and ⌘K stay with a focused text or code field requires s.view.root.command("wrench.delete")',
    ).isEnabled(),
  ).toBe(false);
  // Find… shows its key.
  expect(
    requiredFixtureValue(
      s.view.root.command("wrench.find"),
      'the designer\'s ⌘D, ⌘J and ⌘K stay with a focused text or code field requires s.view.root.command("wrench.find")',
    ).shortcutHint(),
  ).toBe("Ctrl+F");
  s.dispose();
});

test("every key in Wrench's table belongs to one window command", () => {
  const s = setup();
  for (const name of Object.keys(WRENCH_SHORTCUTS)) {
    const owners = s.view.root
      .commands()
      .filter((c) => c.id === `wrench.${name}` || c.id === `code.${name}`);
    expect([name, owners.length]).toEqual([name, 1]);
    for (const chord of wrenchChords(name))
      expect([name, owners[0].getShortcuts()]).toEqual<unknown>([
        name,
        expect.arrayContaining([chord]),
      ]);
  }
  // No two commands share a chord.
  const seen = new Map<string, string>();
  for (const command of s.view.root.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  s.dispose();
});

test("Delete removes a selected tray component, and unbinds a tray cord's label", async () => {
  const s = setup();
  // Cords are placed from measured boxes: every measurement answers one.
  const rect = { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  const command = s.renderer.command.bind(s.renderer);
  s.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect } : command(tree, request);
  const del = () =>
    requiredFixtureValue(
      s.view.root.command("wrench.delete"),
      'Delete removes a selected tray component, and unbinds a tray cord\'s label requires s.view.root.command("wrench.delete")',
    );
  s.store.selection.set([]);
  expect(del().isEnabled()).toBe(false);
  // A tray component, selected on its own.
  const a = requiredFixtureValue(
    s.store.addTrayItem("Signal"),
    'Delete removes a selected tray component, and unbinds a tray cord\'s label requires s.store.addTrayItem("Signal")',
  );
  expect(s.store.selectedTray.get()).toBe(a);
  expect(del().isEnabled()).toBe(true);
  expect(s.key("Delete").handled).toBe(true);
  expect(s.store.doc.get().tray ?? []).toHaveLength(0);
  // A binding label whose target is a tray component: Delete unbinds it.
  const source = requiredFixtureValue(
    s.store.addTrayItem("Signal", "a"),
    'Delete removes a selected tray component, and unbinds a tray cord\'s label requires s.store.addTrayItem("Signal", "a")',
  );
  const target = requiredFixtureValue(
    s.store.addTrayItem("Computed", "b"),
    'Delete removes a selected tray component, and unbinds a tray cord\'s label requires s.store.addTrayItem("Computed", "b")',
  );
  expect(s.store.setFormulaText(target, "formula", "a.value + 1", "Formula")).toBeNull();
  s.store.selectObject(target);
  // The cords layer places its labels on a timer.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const label = descendants(s.view.root).find(
    (n) => n instanceof Text && n.getText() === "b ← a.value + 1",
  ) as Text | undefined;
  expect(label).toBeDefined();
  s.renderer.emit({
    type: "press",
    id: requiredFixtureValue(
      label,
      "Delete removes a selected tray component, and unbinds a tray cord's label requires label",
    ).id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(del().isEnabled()).toBe(true);
  expect(s.key("Delete").handled).toBe(true);
  // Unbound: both components stay; b's formula is gone.
  const tray = s.store.doc.get().tray ?? [];
  expect(tray.map((t) => t.id).sort()).toEqual([source, target].sort());
  expect(tray.find((t) => t.id === target)?.formula ?? "").toBe("");
  s.dispose();
});

test("the explorer's right-click rows for Add and Project Preferences are the commands' own", () => {
  const s = setup();
  const win = s.view.root;
  const rows = s.view.explorerMenuItems("f_1");
  expect(labels(rows)).toEqual([
    "View Code",
    "View Object",
    "—",
    "Add Window",
    "Add Module",
    "Add Test",
    "Add UserControl",
    "Add Record",
    "—",
    "Rename",
    "Remove Window1",
    "—",
    "Project Preferences",
  ]);
  const byId = [
    ["wrench.add-form", 3],
    ["wrench.add-module", 4],
    ["wrench.add-test", 5],
    ["wrench.project-preferences", 12],
  ] as const;
  for (const [id, index] of byId) {
    const command = requiredFixtureValue(
      win.command(id),
      "the explorer's right-click rows for Add and Project Preferences are the commands' own requires win.command(id)",
    );
    expect(rows[index].getText()).toBe(command.getLabel());
    expect(rows[index].getIcon()).toBe(command.getIcon());
    expect(rows[index].isEnabled()).toBe(command.isEnabled());
  }
  // A running program greys the commands, and so their rows.
  s.runState.set("running");
  for (const [id, index] of byId) {
    expect(
      requiredFixtureValue(
        win.command(id),
        "the explorer's right-click rows for Add and Project Preferences are the commands' own requires win.command(id)",
      ).isEnabled(),
    ).toBe(false);
    expect(rows[index].isEnabled()).toBe(false);
  }
  s.runState.set("idle");
  // Choosing a row runs its command once.
  const before = s.project.modules.get().length;
  rows[4].click();
  expect(s.project.modules.get().length).toBe(before + 1);
  s.dispose();
});

test("the designer draws a form's toolbar strip, but not a wallpaper's", () => {
  const s = setup();
  const id = requiredFixtureValue(
    s.store.addCommand(null, 0),
    "the designer draws a form's toolbar strip, but not a wallpaper's requires s.store.addCommand(null, 0)",
  );
  s.store.setCommandProp(id, "text", "Frobnicate");
  s.store.setCommandProp(id, "icon", "zap");
  const name = requiredFixtureValue(
    s.store.commands.get().find((c) => c.id === id),
    "the designer draws a form's toolbar strip, but not a wallpaper's requires s.store.commands.get().find((c) => c.id === id)",
  ).name;
  s.store.setToolbar({ entries: [name], labels: "icons" });
  const strip = () =>
    descendants(frameOf(s)).filter(
      (node) => node.kind === "button" && node.state.semantics.label === "Frobnicate",
    );
  expect(strip()).toHaveLength(1);
  s.project.setInfo({
    app: {
      ...s.project.project.get().project.app,
      entries: [
        { id: "wall", label: "Wall", kind: "wallpaper", category: "wallpaper", startup: "f_1" },
      ],
    },
  });
  expect(strip()).toHaveLength(0);
  s.dispose();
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
  const s = setup((_project, form) => {
    return fixturePromise(() => {
      requests.push(form);
      return answer;
    });
  });
  const id = bindOne(s, "Text", "text", "Data.greeting");
  answer = { values: new Map([[id, { text: "hi there" }]]) };
  // Before the preview: the formula, as today.
  expect(texts(s.wrappers()[0])).toContain("= Data.greeting");
  s.clock.fire();
  await settle();
  expect(requests).toEqual(["Window1"]);
  expect(texts(s.wrappers()[0])).toContain("hi there");
  expect(texts(s.wrappers()[0])).not.toContain("= Data.greeting");
  // The document is untouched, so Properties still shows the row as bound.
  const stored = s.store.doc.get().controls[0];
  expect(stored.binds && propertyAt(stored.binds, "text")?.formula).toBe("Data.greeting");
  expect(stored.props.text).not.toBe("hi there");
  s.dispose();
});

test("a row whose formula fails keeps its last previewed value on the canvas", async () => {
  let answer: BoundPreview = { values: new Map() };
  const s = setup(() => fixturePromise(() => answer));
  const source = s.store.addControlBelow("Input");
  if ("error" in source) throw new Error(source.error);
  const sourceName = requiredFixtureValue(
    s.store.doc.get().controls.find((c) => c.id === source.id),
    "a row whose formula fails keeps its last previewed value on the canvas requires s.store.doc.get().controls.find((c) => c.id === source.id)",
  ).name;
  const id = bindOne(s, "Text", "text", `${sourceName}.text`);
  answer = { values: new Map([[id, { text: "hi there" }]]) };
  s.clock.fire();
  await settle();
  const wrapper = () => s.wrappers().find((w) => texts(w).includes("hi there"));
  expect(wrapper()).toBeDefined();
  // The formula now fails: the canvas keeps the last value it read.
  answer = { values: new Map(), failed: new Map([[id, { text: "text1.Text: kaboom" }]]) };
  s.store.editProperty({ key: "tooltip", value: "x", phase: "commit" });
  s.clock.fire();
  await settle();
  expect(wrapper()).toBeDefined();
  s.dispose();
});

test("a bound boolean row paints the previewed value", async () => {
  const s = setup((project) =>
    fixturePromise(() => ({
      values: new Map([[project.forms[0].doc.controls[0].id, { checked: true }]]),
    })),
  );
  bindOne(s, "Checkbox", "checked", "S.on");
  const checked = () =>
    descendants(s.wrappers()[0]).some((n) => n.state.semantics.checked === true);
  expect(checked()).toBe(false);
  s.clock.fire();
  await settle();
  expect(checked()).toBe(true);
  s.dispose();
});

test("a form with no bound rows never boots a preview", async () => {
  const calls: string[] = [];
  const s = setup((_p, form) => {
    return fixturePromise(() => {
      calls.push(form);
      return { values: new Map() };
    });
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
  expect(calls).toEqual(["Window1"]);
  s.dispose();
});

test("no preview boots while the program runs, and one follows when it ends", async () => {
  const calls: number[] = [];
  const s = setup(() => {
    return fixturePromise(() => {
      calls.push(1);
      return { values: new Map() };
    });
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
  s.dispose();
});

test("leaving the Design tab aborts the preview in flight; coming back asks again for the answer still owed", () => {
  return fixturePromise(() => {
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
    expect(
      requiredFixtureValue(
        flights[0].signal,
        "leaving the Design tab aborts the preview in flight; coming back asks again for the answer still owed requires flights[0].signal",
      ).aborted,
    ).toBe(false);
    const other = s.project.addForm();
    s.project.openDesign(other);
    expect(
      requiredFixtureValue(
        flights[0].signal,
        "leaving the Design tab aborts the preview in flight; coming back asks again for the answer still owed requires flights[0].signal",
      ).aborted,
    ).toBe(true);
    // Back with nothing changed, but the answer was never delivered: ask again.
    s.project.openDesign("f_1");
    s.clock.fire();
    expect(flights).toHaveLength(2);
    s.dispose();
  });
});

test("coming back to a Design tab whose preview landed boots nothing", async () => {
  const calls: string[] = [];
  const s = setup((_p, form) => {
    return fixturePromise(() => {
      calls.push(form);
      return { values: new Map() };
    });
  });
  const other = s.project.addForm();
  s.project.openDesign("f_1");
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1"]);
  s.project.openDesign(other);
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1"]);
  // Changed while away: it asks again.
  s.project.openDesign(other);
  s.store.addControlBelow("Button");
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1", "Window1"]);
  s.dispose();
});

test("moving or resizing a bound control keeps its values without booting the preview", async () => {
  const calls: string[] = [];
  const s = setup((_p, form) => {
    return fixturePromise(() => {
      calls.push(form);
      return { values: new Map() };
    });
  });
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1"]);
  expect(s.store.editProperty({ key: "left", value: 40, phase: "commit" })).toBeNull();
  expect(s.store.editProperty({ key: "width", value: 150, phase: "commit" })).toBeNull();
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1"]);
  // Anything else still asks again.
  expect(s.store.editProperty({ key: "tooltip", value: "Hi", phase: "commit" })).toBeNull();
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1", "Window1"]);
  s.dispose();
});

test("disposing the view aborts a preview in flight", () => {
  return fixturePromise(() => {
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
    s.dispose();
    expect(signal?.aborted).toBe(true);
  });
});

test("two forms keep their own previewed values", async () => {
  const s = setup((project, form) => {
    return fixturePromise(() => {
      const doc = requiredFixtureValue(
        project.forms.find((f) => f.doc.form.name === form),
        "two forms keep their own previewed values requires project.forms.find((f) => f.doc.form.name === form)",
      ).doc;
      return { values: new Map([[doc.controls[0].id, { text: `from ${form}` }]]) };
    });
  });
  bindOne(s, "Text", "text", "Data.greeting");
  const other = s.project.addForm();
  s.project.openDesign(other);
  const second = requiredFixtureValue(
    s.project.storeOf(other),
    "two forms keep their own previewed values requires s.project.storeOf(other)",
  );
  const added = second.addControlBelow("Text");
  if ("error" in added) throw new Error(added.error);
  second.selectOnly(added.id);
  expect(second.bindFormula("text", "Data.other", false)).toBeNull();
  s.clock.fire();
  await settle();
  expect(texts(s.wrappers()[0])).toContain("from Window2");
  s.project.openDesign("f_1");
  s.clock.fire();
  await settle();
  expect(texts(s.wrappers()[0])).toContain("from Window1");
  expect(texts(s.wrappers()[0])).not.toContain("from Window2");
  s.dispose();
});

test("a preview error is one Output line per distinct message, across forms", async () => {
  const s = setup(() =>
    fixturePromise(() => ({ values: new Map(), error: "Data is not defined" })),
  );
  s.view.dock.show("output").activatePanel("output");
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  const other = s.project.addForm();
  s.project.openDesign(other);
  const second = requiredFixtureValue(
    s.project.storeOf(other),
    "a preview error is one Output line per distinct message, across forms requires s.project.storeOf(other)",
  );
  const added = second.addControlBelow("Text");
  if ("error" in added) throw new Error(added.error);
  second.selectOnly(added.id);
  expect(second.bindFormula("text", "Data.other", false)).toBeNull();
  s.clock.fire();
  await settle();
  const lines = texts(s.view.root).filter((t) => t.includes("Data is not defined"));
  expect(lines).toHaveLength(1);
  s.dispose();
});

test("a preview nobody said yes to boots nothing, says so once, and follows a yes", async () => {
  const requests: string[] = [];
  const again = signal(0);
  let may: PreviewAnswer = "later";
  const s = setup(
    (_project, form) =>
      fixturePromise(() => {
        requests.push(form);
        return { values: new Map() };
      }),
    manualClock(),
    { mayPreview: () => Promise.resolve(may), previewAgain: again },
  );
  s.view.dock.show("output").activatePanel("output");
  const said = () => texts(s.view.root).filter((t) => t.includes("Design previews are off"));
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  // The window is only opening: nothing to say yet.
  expect([requests, said()]).toEqual([[], []]);
  may = "no";
  again.set(1);
  s.clock.fire();
  await settle();
  bindOne(s, "Text", "text", "Data.other");
  s.clock.fire();
  await settle();
  expect(requests).toEqual([]);
  expect(said()).toHaveLength(1);
  may = { project: s.project.project.get() };
  again.set(2);
  s.clock.fire();
  await settle();
  expect(requests).toEqual(["Window1"]);
  // Nothing was off: another yes boots nothing more.
  again.set(3);
  expect(s.clock.count()).toBe(0);
  s.dispose();
});

test("a Design | Code split keeps previewing while the Code tab has the focus", async () => {
  const calls: string[] = [];
  const s = setup((_p, form) => {
    return fixturePromise(() => {
      calls.push(form);
      return { values: new Map() };
    });
  });
  bindOne(s, "Text", "text", "Data.greeting");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1"]);
  // Code beside Design, the focus in Code: the Design tab is still shown.
  s.project.openCode("f_1");
  s.view.tabs.splitTab(codeTabId("f_1"), "right");
  expect(s.project.activeTab.get()).toBe(codeTabId("f_1"));
  s.store.addControlBelow("Button");
  s.clock.fire();
  await settle();
  expect(calls).toEqual(["Window1", "Window1"]);
  s.dispose();
});

test("Last Position (Ctrl+Shift+F2) jumps back after Go to Definition and clears when emptied", () => {
  const s = setup();
  const selections: Array<{ line: number; col: number }> = [];
  let expression = "";
  const origCommand = s.renderer.command.bind(s.renderer);
  s.renderer.command = (tree, request) => {
    if (request.type === "code-editor") {
      if (request.action.type === "read-document")
        return { type: "code-editor", result: { type: "string", value: "" } };
      if (request.action.type === "read-expression")
        return { type: "code-editor", result: { type: "string", value: expression } };
      if (request.action.type === "set-selection")
        selections.push({ line: request.action.line, col: request.action.col });
      return { type: "none" };
    }
    return origCommand(tree, request);
  };
  const lastPosition = () =>
    requiredFixtureValue(
      s.view.root.command("wrench.last-position"),
      'Last Position test requires s.view.root.command("wrench.last-position")',
    );
  expect(lastPosition().isEnabled()).toBe(false);
  expect(lastPosition().getShortcuts()).toEqual(["ctrl+shift+f2"]);

  const moduleId = s.project.addModule();
  s.project.setModuleCode(moduleId, "class Module1 {\n  static greet() { 1 }\n}\n");
  s.store.setCode("class Form1 is Window {\n  run() {\n    Module1.greet()\n  }\n}\n");
  s.project.openCode("f_1");

  // Put caret on line 3 in Form1, then press F12 on Module1.greet.
  s.view.showCode("f_1", 3);
  expect(s.project.activeTab.get()).toBe(codeTabId("f_1"));
  expression = "Module1.greet";
  expect(s.key("F12", { inText: true }).handled).toBe(true);
  expect(s.project.activeTab.get()).toBe(codeTabId(moduleId));
  expect(selections.at(-1)?.line).toBe(2);
  expect(lastPosition().isEnabled()).toBe(true);

  // Ctrl+Shift+F2 returns to Form1 at line 3, then line 1, then empties.
  selections.length = 0;
  expect(s.key("F2", { ctrl: true, shift: true, inText: true }).handled).toBe(true);
  expect(s.project.activeTab.get()).toBe(codeTabId("f_1"));
  expect(selections.at(-1)).toEqual({ line: 3, col: 1 });
  expect(lastPosition().isEnabled()).toBe(true);

  expect(s.key("F2", { ctrl: true, shift: true, inText: true }).handled).toBe(true);
  expect(s.project.activeTab.get()).toBe(codeTabId("f_1"));
  expect(selections.at(-1)).toEqual({ line: 1, col: 1 });
  expect(lastPosition().isEnabled()).toBe(false);

  // Removing a unit prunes it from history so Last Position disables cleanly.
  s.project.openCode(moduleId);
  s.view.showCode("f_1", 3);
  expect(lastPosition().isEnabled()).toBe(true);
  s.project.removeModule(moduleId);
  expect(lastPosition().isEnabled()).toBe(false);

  s.dispose();
});
