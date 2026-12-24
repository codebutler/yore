import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildSheetView, type SheetViewOpts } from "./view.ts";
import { STRUCTURE_COMMANDS, structureShortcut } from "./structure.ts";
import type { SheetPlaceMove } from "./share-binding.ts";
import { createSheetDriver, type SheetEntry } from "./sheet-window.ts";
import { emptyBody } from "./sheet-model.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "sheet-test", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "sheet-test");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function recordingOpts(calls: string[], over: Partial<SheetViewOpts> = {}): SheetViewOpts {
  return {
    onCmd: (cmd) => calls.push(`cmd:${cmd}`),
    onFmt: (fmt) => calls.push(`fmt:${fmt}`),
    onStructure: (axis, kind) => calls.push(`${kind}:${axis}`),
    onClipart: () => calls.push("clipart"),
    onFancyText: () => calls.push("fancytext"),
    onShare: () => calls.push("share"),
    canShare: true,
    onShareStatusClick: () => calls.push("share-status"),
    ...over,
  };
}

// The four insert/delete buttons shipped wired to `() => {}` (a port of a
// classic toolbar that never had handlers): they rendered, looked enabled,
// and did nothing. Every command must reach the app.
test("every Sheet command dispatches to the app", () => {
  const calls: string[] = [];
  const view = buildSheetView(recordingWindow(new RecordingRenderer()), recordingOpts(calls));
  const expected: Record<string, string> = {
    "sheet.bold": "cmd:bold",
    "sheet.italic": "cmd:italic",
    "sheet.align-left": "cmd:alignLeft",
    "sheet.align-center": "cmd:alignCenter",
    "sheet.align-right": "cmd:alignRight",
    "sheet.format-number": "fmt:number",
    "sheet.format-currency": "fmt:currency",
    "sheet.format-percent": "fmt:percent",
    "sheet.fancy-text": "fancytext",
    "sheet.clipart": "clipart",
    "sheet.share": "share",
  };
  for (const [id, call] of Object.entries(expected)) {
    calls.length = 0;
    expect(view.handle.root.command(id)?.run()).toBe(true);
    expect({ id, calls: [...calls] }).toEqual({ id, calls: [call] });
  }
  view.dispose();
});

test("the insert/delete commands ask for the matching row/column edit", () => {
  const calls: string[] = [];
  const view = buildSheetView(recordingWindow(new RecordingRenderer()), recordingOpts(calls));
  for (const command of STRUCTURE_COMMANDS) {
    requiredFixtureValue(
      view.handle.root.command(command.id),
      "the insert/delete commands ask for the matching row/column edit requires view.root.command(command.id)",
    ).run();
    expect(calls.at(-1)).toBe(`${command.kind}:${command.axis}`);
  }
  expect(calls).toHaveLength(4);
  view.dispose();
});

test("a read-only sheet disables every editing command and leaves YoreLink", () => {
  const calls: string[] = [];
  const view = buildSheetView(recordingWindow(new RecordingRenderer()), recordingOpts(calls));
  const editing = view.handle.root.commands().filter((c) => c.id !== "sheet.share");
  expect(editing.length).toBe(14);
  expect(editing.every((c) => c.isEnabled())).toBe(true);
  view.handle.setEditable(false);
  for (const command of editing) {
    expect({ id: command.id, enabled: command.isEnabled() }).toEqual({
      id: command.id,
      enabled: false,
    });
    expect(command.run()).toBe(false);
  }
  expect(calls).toEqual([]);
  expect(view.handle.root.command("sheet.share")?.isEnabled()).toBe(true);
  view.handle.setEditable(true);
  expect(view.handle.root.command("sheet.bold")?.isEnabled()).toBe(true);
  view.dispose();
});

test("the structure shortcuts map Ctrl/⌘+Alt+=/- (Shift = column) to their commands", () => {
  const key = (code: string, mods: { shift?: boolean; meta?: boolean; alt?: boolean } = {}) => ({
    code,
    ctrl: !mods.meta,
    meta: !!mods.meta,
    alt: mods.alt ?? true,
    shift: !!mods.shift,
  });
  expect(structureShortcut(key("Equal"))?.id).toBe("sheet.insert-row");
  expect(structureShortcut(key("Equal", { shift: true }))?.id).toBe("sheet.insert-column");
  expect(structureShortcut(key("Minus", { meta: true }))?.id).toBe("sheet.delete-row");
  expect(structureShortcut(key("Minus", { shift: true }))?.id).toBe("sheet.delete-column");
  expect(structureShortcut(key("Equal", { alt: false }))).toBeNull();
  expect(structureShortcut(key("KeyA"))).toBeNull();
});

/** A sheet window with the real driver wired, as the lifecycle builds it. */
async function withDriver(renderer: RecordingRenderer, calls: string[]) {
  const view = buildSheetView(recordingWindow(renderer), recordingOpts(calls));
  const entry: SheetEntry = {
    win: view.handle.root,
    view: view.handle,
    driver: null,
    id: null,
    path: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: true,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    state: emptyBody(),
    active: { col: 1, row: 1 },
    selection: null,
    selectedImageId: null,
    scheduleSave: () => {},
    recordHistory: () => {},
    applyCollab: () => {},
    structureChanged: null,
  };
  entry.driver = createSheetDriver(view.handle.sheet, view.handle.formula, entry);
  await entry.driver.ready;
  // A peer opens read-only until its host connects.
  entry.driver.setPeerEditable(true);
  return Object.assign(view, { entry });
}

function keyStroke(
  renderer: RecordingRenderer,
  id: string,
  stroke: { key: string; code: string; shift?: boolean; meta?: boolean },
  inText = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    key: stroke.key,
    code: stroke.code,
    modifiers: {
      shift: !!stroke.shift,
      ctrl: !stroke.meta,
      meta: !!stroke.meta,
      alt: true,
    },
    repeat: false,
    composing: false,
  });
}

test("each structure chord runs its command once, with the grid focused", async () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = await withDriver(renderer, calls);
  const id = view.handle.sheet.id;
  for (const [stroke, expected] of [
    [{ key: "=", code: "Equal" }, "insert:row"],
    // Shift makes the produced character "+", and ⌥ on a Mac another one.
    [{ key: "+", code: "Equal", shift: true }, "insert:col"],
    [{ key: "–", code: "Minus", meta: true }, "delete:row"],
    [{ key: "_", code: "Minus", shift: true }, "delete:col"],
  ] as const) {
    calls.length = 0;
    const response = keyStroke(renderer, id, stroke);
    expect({ stroke, calls: [...calls] }).toEqual({ stroke, calls: [expected] });
    expect(response).toMatchObject({ type: "consume" });
  }
  // Another Alt chord is no structure command.
  calls.length = 0;
  keyStroke(renderer, id, { key: "a", code: "KeyA" });
  expect(calls).toEqual([]);
  view.dispose();
});

test("a structure chord does nothing on a read-only sheet", async () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = await withDriver(renderer, calls);
  view.handle.setEditable(false);
  keyStroke(renderer, view.handle.sheet.id, { key: "=", code: "Equal" });
  expect(calls).toEqual([]);
  view.dispose();
});

test("a structure chord does nothing while a text field in the sheet has the focus", async () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = await withDriver(renderer, calls);
  // The formula bar, and the grid's own cell editor (a text field inside it).
  for (const id of [view.handle.formula.id, view.handle.sheet.id]) {
    const response = keyStroke(renderer, id, { key: "=", code: "Equal" }, true);
    expect(response).toMatchObject({ type: "consume" });
  }
  expect(calls).toEqual([]);
  // A Windows AltGr character (Ctrl+Alt) on the chord's key types: German
  // AltGr+ß gives a backslash on Minus, French AltGr gives "}" on Equal.
  for (const stroke of [
    { key: "\\", code: "Minus" },
    { key: "}", code: "Equal" },
  ]) {
    for (const id of [view.handle.formula.id, view.handle.sheet.id]) {
      const response = keyStroke(renderer, id, stroke, true);
      expect({ stroke, response }).not.toMatchObject({ response: { type: "consume" } });
    }
  }
  expect(calls).toEqual([]);
  // With the grid itself focused the chord still runs.
  keyStroke(renderer, view.handle.sheet.id, { key: "=", code: "Equal" });
  expect(calls).toEqual(["insert:row"]);
  view.dispose();
});

test("what is typed goes along with its row, and never over what somebody else wrote", async () => {
  const renderer = new RecordingRenderer();
  const view = await withDriver(renderer, []);
  const { entry } = view;
  const { sheet, formula } = view.handle;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const press = (id: string, key: string) =>
    renderer.emit({
      type: "key",
      id,
      kind: "down",
      key,
      code: "",
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
      repeat: false,
      composing: false,
    });
  const inserted: SheetPlaceMove = (axis, place) => ({
    place: axis === "row" ? place + 1 : place,
    isGone: false,
  });
  const deleted: SheetPlaceMove = (axis, place) => ({ place, isGone: axis === "row" });
  try {
    // In the cell: a row is inserted before it. Enter counts at once.
    press(sheet.id, "7");
    entry.state.cells = { A1: { v: "theirs" } };
    entry.applyCollab(inserted);
    press(sheet.id, "Enter");
    expect(entry.state.cells).toEqual({ A1: { v: "theirs" }, A2: { v: 7 } });
    await settle();

    // Its row is deleted, and the next one has something in it.
    entry.active = { col: 1, row: 1 };
    entry.applyCollab((_, place) => ({ place, isGone: false }));
    await settle();
    press(sheet.id, "8");
    entry.applyCollab(deleted);
    await settle();
    expect(sheet.isEditing()).toBe(true);
    expect(entry.active).toEqual({ col: 1, row: 3 });
    press(sheet.id, "Enter");
    expect(entry.state.cells).toEqual({ A1: { v: "theirs" }, A2: { v: 7 }, A3: { v: 8 } });
    await settle();

    // In the formula field.
    entry.active = { col: 2, row: 1 };
    renderer.emit({ type: "input", id: formula.id, value: "typed" });
    entry.applyCollab(inserted);
    await settle();
    expect(formula.getValue()).toBe("typed");
    press(formula.id, "Enter");
    expect(entry.state.cells.B2).toEqual({ v: "typed" });
  } finally {
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    view.dispose();
  }
});

test("a peer edit owns its original publish completion and preserves null file identity", async () => {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "sheet-peer-publish" } });
  host.environment.mount(window);
  const view = buildSheetView(window, recordingOpts([]));
  const entry: SheetEntry = {
    win: window,
    view: view.handle,
    driver: null,
    id: null,
    path: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: true,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    state: emptyBody(),
    active: { col: 1, row: 1 },
    selection: null,
    selectedImageId: null,
    scheduleSave() {},
    recordHistory() {},
    applyCollab() {},
    structureChanged: null,
  };
  const { promise: published, reject } = Promise.withResolvers<undefined>();
  const admitted: Promise<unknown>[] = [];
  const own = host.environment.retirement.own.bind(host.environment.retirement);
  host.environment.retirement.own = function (completion) {
    admitted.push(completion);
    own(completion);
  };
  const driver = createSheetDriver(view.handle.sheet, view.handle.formula, entry);
  entry.driver = driver;
  try {
    await driver.ready;
    driver.setPeerEditable(true);
    const calls: string[] = [];
    entry.shareMod = {
      isSharing(candidate) {
        expect(candidate).toBe(entry);
        return true;
      },
      pushLocal(candidate) {
        expect(candidate).toBe(entry);
        calls.push("publish");
        return published;
      },
      stopSharing() {
        return Promise.resolve();
      },
    };
    driver.scheduleSave();
    expect(calls).toEqual(["publish"]);
    expect(admitted).toContain(published);
    expect(entry.id).toBeNull();
    expect(entry.path).toBeNull();
    expect(driver.flushSave()).toBeUndefined();
    let settled = false;
    const retired = host.environment.retirement.settled().then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    driver.dispose();
    window.dispose();
    const failure = new Error("peer publish failed");
    reject(failure);
    expect(await retired).toBe(failure);
  } finally {
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    driver.dispose();
    view.dispose();
    window.dispose();
    host.environment.dispose();
  }
});
