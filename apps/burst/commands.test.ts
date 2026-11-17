import { createBurstDriver, type BurstEntry } from "./burst-window.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Box, Button, Input, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { buildBurstView, type BurstViewOpts } from "./view.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "burst-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "burst-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[] = [], over: Partial<BurstViewOpts> = {}): BurstViewOpts {
  return {
    onToolPick: (tool) => calls.push(`tool:${tool}`),
    onSnapToggle: () => calls.push("snap"),
    onPlace: () => calls.push("place"),
    onExitSymbol: () => calls.push("exit-symbol"),
    onDelete: () => calls.push("delete"),
    onGroup: () => calls.push("group"),
    onUngroup: () => calls.push("ungroup"),
    onReorder: (where) => calls.push(`reorder:${where}`),
    onSelectAll: () => calls.push("select-all"),
    onUndo: () => calls.push("undo"),
    onRedo: () => calls.push("redo"),
    onShare: () => calls.push("share"),
    canShare: true,
    onShareStatusClick() {},
    onDocResize() {},
    docMin: 16,
    docMax: 4096,
    historyPanel: () => new Box(),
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

const TOOL_CHORDS: Record<string, string | undefined> = {
  select: "v",
  rect: "r",
  ellipse: "o",
  line: "l",
  pen: "p",
  subselect: "a",
  text: "t",
  slice: undefined,
};

const COMMAND_IDS = [
  ...Object.keys(TOOL_CHORDS).map((id) => `burst.tool-${id}`),
  "burst.place-image",
  "burst.snap",
  "burst.group",
  "burst.ungroup",
  "burst.bring-forward",
  "burst.send-backward",
  "burst.bring-to-front",
  "burst.send-to-back",
  "burst.delete",
  "burst.share",
];

test("Burst declares its commands, a title list and an empty default toolbar", () => {
  const view = buildBurstView(recordingWindow(), opts());
  const win = view.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of COMMAND_IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["burst.share"]);
  // A fresh Burst draws no toolbar strip.
  expect(win.toolbarEntries()).toEqual([]);
  for (const [tool, chord] of Object.entries(TOOL_CHORDS)) {
    const command = requiredFixtureValue(
      win.command(`burst.tool-${tool}`),
      "Burst declares its commands, a title list and an empty default toolbar requires win.command(`burst.tool-${tool}`)",
    );
    expect(command.getGroup()).toBe("Tools");
    expect(command.getShortcuts()).toEqual(chord ? [chord] : []);
  }
  expect(win.command("burst.place-image")?.getLabel()).toBe("Place Image…");
  expect(win.command("burst.snap")?.getLabel()).toBe("Snap to Pixel Grid");
  expect(win.command("burst.snap")?.isChecked()).toBe(true);
  expect(win.command("burst.group")?.getShortcuts()).toEqual(["mod+g"]);
  expect(win.command("burst.ungroup")?.getShortcuts()).toEqual(["mod+shift+g"]);
  expect(win.command("burst.bring-forward")?.getShortcuts()).toEqual(["mod+]"]);
  expect(win.command("burst.send-backward")?.getShortcuts()).toEqual(["mod+["]);
  expect(win.command("burst.bring-to-front")?.getShortcuts()[0]).toBe("mod+shift+]");
  expect(win.command("burst.send-to-back")?.getShortcuts()[0]).toBe("mod+shift+[");
  expect(win.command("burst.delete")?.getShortcuts()).toEqual(["delete", "backspace"]);
});

test("no titlebar menu is left in Burst's sources", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
  expect(source).not.toContain("titleMenu");
  expect(source).not.toContain("win.menu(");
  expect(source).not.toContain("viewMenuItems");
});

test("a guest window has no titlebar menu; its View rows are the dock's panel commands", () => {
  const view = buildBurstView(recordingWindow(), opts([], { canShare: false }));
  const win = view.root;
  const ids = win.commands().map((c) => c.id);
  for (const panel of ["tools", "props", "layers", "history"])
    expect(ids).toContain(`view.panel.${panel}`);
  expect(ids).toContain("view.reset-layout");
  // A peer leaves by closing: no YoreLink command, nor a row for it.
  expect(win.command("burst.share")).toBeNull();
  expect(win.getTitleCommands()).toEqual([]);
  expect(ids.some((id) => id.startsWith("doc."))).toBe(false);
  expect(win.command("burst.tool-rect")).toBeDefined();
});

test("the tool toggles follow the tool, and Snap follows the snap setting", () => {
  const view = buildBurstView(recordingWindow(), opts());
  const win = view.root;
  const checked = () =>
    Object.keys(TOOL_CHORDS).filter((t) => win.command(`burst.tool-${t}`)?.isChecked());
  expect(checked()).toEqual(["select"]);
  view.setActiveTool("pen");
  expect(checked()).toEqual(["pen"]);
  view.setSnap(false);
  expect(win.command("burst.snap")?.isChecked()).toBe(false);
});

test("each letter picks its tool once, but not while typing", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const input = new Input();
  const view = buildBurstView(recordingWindow(renderer), opts(calls));
  view.root.child(input);
  for (const [tool, key] of Object.entries(TOOL_CHORDS)) {
    if (!key) continue;
    calls.length = 0;
    const response = press(renderer, view.canvas.id, key);
    expect(calls).toEqual([`tool:${tool}`]);
    expect(response).toMatchObject({ type: "consume" });
  }
  // The same letters typed into the text tool's field are text, not tools.
  calls.length = 0;
  for (const key of ["v", "r", "o", "l", "p", "a", "t"]) press(renderer, input.id, key, {}, true);
  expect(calls).toEqual([]);
});

test("Group, Ungroup and the arrange chords each run once", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildBurstView(recordingWindow(renderer), opts(calls));
  const id = view.canvas.id;
  const cases: Array<[string, Record<string, boolean>, string]> = [
    ["g", { ctrl: true }, "group"],
    ["g", { ctrl: true, shift: true }, "ungroup"],
    ["]", { ctrl: true }, "reorder:up"],
    ["[", { meta: true }, "reorder:down"],
    ["]", { ctrl: true, shift: true }, "reorder:front"],
    ["}", { ctrl: true, shift: true }, "reorder:front"],
    ["[", { meta: true, shift: true }, "reorder:back"],
    ["{", { meta: true, shift: true }, "reorder:back"],
  ];
  for (const [key, mods, expected] of cases) {
    calls.length = 0;
    press(renderer, id, key, mods);
    expect(calls).toEqual([expected]);
  }
});

test("Delete and Backspace delete once, but not while typing", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const input = new Input();
  const view = buildBurstView(recordingWindow(renderer), opts(calls));
  view.root.child(input);
  press(renderer, view.canvas.id, "Delete");
  expect(calls).toEqual(["delete"]);
  calls.length = 0;
  press(renderer, view.canvas.id, "Backspace");
  expect(calls).toEqual(["delete"]);
  calls.length = 0;
  press(renderer, input.id, "Backspace", {}, true);
  expect(calls).toEqual([]);
});

test("a read-only window greys the editing commands out and ignores their chords", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildBurstView(recordingWindow(renderer), opts(calls));
  view.setEditable(false);
  for (const id of COMMAND_IDS.filter((c) => c !== "burst.share" && c !== "burst.snap"))
    expect(view.root.command(id)?.isEnabled()).toBe(false);
  press(renderer, view.canvas.id, "r");
  press(renderer, view.canvas.id, "Delete");
  press(renderer, view.canvas.id, "g", { ctrl: true });
  expect(calls).toEqual([]);
  view.setEditable(true);
  expect(view.root.command("burst.delete")?.isEnabled()).toBe(true);
});

test("the canvas declares select-all, undo and redo as edit operations", () => {
  const calls: string[] = [];
  const view = buildBurstView(recordingWindow(), opts(calls));
  expect(view.canvas.getEditOperations()).toEqual(["select-all"]);
  view.setHistoryState(true, false);
  expect(view.canvas.getEditOperations()).toEqual(["select-all", "undo"]);
  view.setHistoryState(true, true);
  expect(view.canvas.getEditOperations()).toEqual(["select-all", "undo", "redo"]);
  view.setEditable(false);
  expect(view.canvas.getEditOperations()).toEqual([]);
});

test("pressing the canvas gives it the focus, so its edit keys reach it", () => {
  const renderer = new RecordingRenderer();
  const view = buildBurstView(recordingWindow(renderer), opts());
  renderer.emit({
    type: "vector-canvas-pointer",
    id: view.canvas.id,
    sample: { phase: "down", x: 1, y: 1, pointerId: 1, pointerType: "mouse", button: 0 },
  } as never);
  expect(renderer.focusRequests.map((request) => request.id)).toContain(view.canvas.id);
});

test("Select All works with the focus in a docked panel, once, and adds no Tab stop", () => {
  const host = recordingEnvironment(800);
  const calls: string[] = [];
  const win = new Window({ frame: { name: "burst-edit-panel" } });
  const view = buildBurstView(win, opts(calls));
  const inPanel = new Button("Panel");
  view.layersHost.child(inPanel);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  try {
    const focus = (id: number) => {
      requiredFixtureValue(
        host.renderer.mounts.at(-1),
        "Select All works with the focus in a docked panel, once, and adds no Tab stop requires host.renderer.mounts.at(-1)",
      ).inputs.observeFocus({ id, focused: true });
    };
    focus(inPanel.id);
    expect(
      requiredFixtureValue(
        win.command("edit.select-all"),
        'Select All works with the focus in a docked panel, once, and adds no Tab stop requires win.command("edit.select-all")',
      ).isEnabled(),
    ).toBe(true);
    requiredFixtureValue(
      win.command("edit.select-all"),
      'Select All works with the focus in a docked panel, once, and adds no Tab stop requires win.command("edit.select-all")',
    ).run();
    expect(calls).toEqual(["select-all"]);
    // The dock only routes it: it is no focus stop and takes no press.
    const { control } = widgetKernel(view.dock).state;
    expect([control.focusStop, control.pressFocus]).toEqual([undefined, undefined]);
    // The canvas, nearer the focus, answers once when it has it.
    calls.length = 0;
    focus(view.canvas.id);
    requiredFixtureValue(
      win.command("edit.select-all"),
      'Select All works with the focus in a docked panel, once, and adds no Tab stop requires win.command("edit.select-all")',
    ).run();
    expect(calls).toEqual(["select-all"]);
    view.setEditable(false);
    focus(inPanel.id);
    expect(
      requiredFixtureValue(
        win.command("edit.select-all"),
        'Select All works with the focus in a docked panel, once, and adds no Tab stop requires win.command("edit.select-all")',
      ).isEnabled(),
    ).toBe(false);
  } finally {
    remove();
    host.environment.dispose();
  }
});

test("the keys that stay keys are the only ones left in the key handler", () => {
  const source = readFileSync(new URL("./burst-window.ts", import.meta.url), "utf8");
  expect(source).not.toContain("historyKeydown");
  expect(source).not.toContain('case "Delete"');
  expect(source).not.toContain('setTool(entry, "rect")');
  expect(source).toContain("nudgeSelection(entry, dx, dy)");
});

test("the YoreLink command follows whether the document is shared", () => {
  const calls: string[] = [];
  const view = buildBurstView(recordingWindow(), opts(calls));
  const share = requiredFixtureValue(
    view.root.command("burst.share"),
    'the YoreLink command follows whether the document is shared requires view.root.command("burst.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  share.run();
  expect(calls).toEqual(["share"]);
  view.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
});

test("with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback", () => {
  const host = recordingEnvironment(800);
  const calls: string[] = [];
  const win = new Window({ frame: { name: "burst-edit" } });
  const view = buildBurstView(win, opts(calls));
  // The document window's history answers the standard commands at window level.
  win.editOperations(["undo", "redo"]).onEditCommand((operation) => calls.push(`doc:${operation}`));
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  try {
    view.setHistoryState(true, true);
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: view.canvas.id, focused: true });
    requiredFixtureValue(
      win.command("edit.undo"),
      'with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback requires win.command("edit.undo")',
    ).run();
    expect(calls).toEqual(["undo"]);
    calls.length = 0;
    requiredFixtureValue(
      win.command("edit.redo"),
      'with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback requires win.command("edit.redo")',
    ).run();
    expect(calls).toEqual(["redo"]);
    calls.length = 0;
    requiredFixtureValue(
      win.command("edit.select-all"),
      'with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback requires win.command("edit.select-all")',
    ).run();
    expect(calls).toEqual(["select-all"]);
    // Read-only: the canvas declines Select All.
    view.setEditable(false);
    expect(
      requiredFixtureValue(
        win.command("edit.select-all"),
        'with the canvas focused, Undo and Redo run the canvas operation once, not the document fallback requires win.command("edit.select-all")',
      ).isEnabled(),
    ).toBe(false);
  } finally {
    remove();
    host.environment.dispose();
  }
});

test("peer driver keeps its pending null document and never invents a file id or path", async () => {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "burst-peer-initialization" } });
  host.environment.mount(window);
  const view = buildBurstView(window, opts());
  const entry: BurstEntry = {
    win: window,
    view,
    driver: null,
    path: null,
    id: null,
    doc: null,
    panels: null,
    tool: "select",
    snap: true,
    selectedId: null,
    selectedIds: new Set(),
    activeLayerId: null,
    saveTimer: null,
    history: null,
    unfollow: null,
    drag: null,
    marquee: null,
    pen: null,
    editing: null,
    symbolEdit: null,
    share: null,
    shareMod: null,
    shareInfo: null,
    readOnly: true,
    isPeer: true,
    serializeDoc: null,
  };
  try {
    const driver = createBurstDriver(
      {
        canvas: view.canvas,
        props: view.propsHost,
        layers: view.layersHost,
        layerTools: view.layerToolsHost,
      },
      entry,
    );
    expect(driver.getDoc()).toBeNull();
    expect(entry.serializeDoc?.()).toBe("null");
    await driver.ready;
    expect(driver.getDoc()).not.toBeNull();
    expect(entry.id).toBeNull();
    expect(entry.path).toBeNull();
    expect(driver.flushSave()).toBeUndefined();
    expect(entry.saveTimer).toBeNull();
  } finally {
    window.dispose();
    host.environment.dispose();
  }
});

function burstDescendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(burstDescendants)];
}

for (const route of ["command", "palette"] as const) {
  test(`Burst ${route} retains callback work, receiver and original failure after disposal`, async () => {
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: `burst-${route}-completion` } });
    host.environment.mount(window);
    const { promise: completion, reject } = Promise.withResolvers<undefined>();
    const admitted: Promise<unknown>[] = [];
    const own = host.environment.retirement.own.bind(host.environment.retirement);
    host.environment.retirement.own = (work) => {
      admitted.push(work);
      own(work);
    };
    const receivers: unknown[] = [];
    const calls: string[] = [];
    function action(this: unknown) {
      receivers.push(this);
      calls.push(route);
      if (route === "palette") window.dispose();
      return completion;
    }
    const callbacks = opts([], route === "command" ? { onGroup: action } : { onPlace: action });
    buildBurstView(window, callbacks);
    windowSystem(window).reveal(false);
    window.setVisibility(true).activate();
    window.flush();
    const button =
      route === "command"
        ? requiredFixtureValue(window.command("burst.group"), "Burst declares Group").toolButton()
        : requiredFixtureValue(
            burstDescendants(window).find(
              (node) => widgetKernel(node).state.semantics.label === "Place image…",
            ),
            "Burst's palette has its Place Image action",
          );
    if (route === "command") window.child(button);
    window.flush();
    try {
      host.renderer.emit({
        type: "press",
        id: button.id,
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        pointerType: "mouse",
        bounds: { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(calls).toEqual([route]);
      expect(receivers.at(0)).toBe(callbacks);
      if (route === "palette") expect(admitted).toContain(completion);
      else expect(admitted.length).toBeGreaterThan(0);
      let finished = false;
      const settled = host.environment.retirement.settled().then(
        () => {
          finished = true;
        },
        (error: unknown) => {
          finished = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(finished).toBe(false);
      window.dispose();
      const failure = new Error(`${route} action failed`);
      reject(failure);
      expect(await settled).toBe(failure);
    } finally {
      window.dispose();
      host.environment.dispose();
    }
  });
}
