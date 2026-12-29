// The standard editing commands (Undo … Select All): every app window has
// them, they go to whatever has the focus (the nearest declaring widget, else
// the window), and a text field keeps its own editing keys.

import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { recordingEnvironment } from "../test-environment.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import type { TextSelection } from "../../platform/renderer/types.ts";
import { bindClipboardHost } from "../../platform/clipboard.ts";
import { Command } from "../commands.ts";
import { standardChord } from "../shortcuts.ts";
import { addEditCommands } from "./edit-commands.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Input } from "./widgets/input.ts";
import { Window } from "./widgets/window.ts";
import { UndoHistory } from "../undo-history.ts";
import type { Widget } from "./widgets/widget.ts";

let unbind: (() => void) | null = null;
const clipboard = { text: null as string | null, writes: 0 };

/** A host clipboard a command can reach. */
function bindClipboard(): void {
  clipboard.text = null;
  clipboard.writes = 0;
  unbind = bindClipboardHost({
    readText: () => fixturePromise(() => clipboard.text),
    writeText: (text) => {
      return fixturePromise(() => {
        clipboard.writes++;
        clipboard.text = text;
        return true;
      });
    },
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
}

afterEach(() => {
  unbind?.();
  unbind = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A shown window with edit commands, built from `children`. */
function setup(...children: Widget[]) {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "edit-commands" } });
  for (const child of children) win.child(child);
  host.environment.mount(win);
  win.visible(true).activate();
  const remove = addEditCommands(win);
  const inputs = requiredFixtureValue(
    host.renderer.mounts.at(-1),
    "sdk/gui/internal/edit-commands.test.ts requires host.renderer.mounts.at(-1)",
  ).inputs;
  const focus = (widget: Widget) => {
    inputs.observeFocus({ id: widget.id, focused: true });
  };
  const enabled = (operation: string) =>
    requiredFixtureValue(
      win.command(`edit.${operation}`),
      "sdk/gui/internal/edit-commands.test.ts requires win.command(`edit.${operation}`)",
    ).isEnabled();
  return {
    host,
    win,
    inputs,
    focus,
    enabled,
    dispose(this: void) {
      remove();
      host.environment.dispose();
    },
  };
}

test("every operation is a command in group Edit with the standard chord", () => {
  const { win, dispose } = setup(new Button("Go"));
  try {
    const edit = win.commands().filter((command) => command.id.startsWith("edit."));
    expect(edit.map((command) => command.id)).toEqual([
      "edit.undo",
      "edit.redo",
      "edit.cut",
      "edit.copy",
      "edit.paste",
      "edit.select-all",
    ]);
    expect(edit.map((command) => command.getLabel())).toEqual([
      "Undo",
      "Redo",
      "Cut",
      "Copy",
      "Paste",
      "Select All",
    ]);
    expect(edit.every((command) => command.getGroup() === "Edit")).toBe(true);
    expect(
      requiredFixtureValue(
        win.command("edit.copy"),
        'every operation is a command in group Edit with the standard chord requires win.command("edit.copy")',
      ).getShortcut(),
    ).toBe("mod+c");
  } finally {
    dispose();
  }
});

test("redo runs on both Ctrl+Shift+Z and Ctrl+Y, whatever the platform", () => {
  const button = new Button("Go");
  const log: string[] = [];
  const { host, win, enabled, dispose } = setup(button);
  try {
    win.editOperations(["redo"]).onEditCommand((operation) => void log.push(operation));
    expect(enabled("redo")).toBe(true);
    const chords = requiredFixtureValue(
      win.command("edit.redo"),
      'redo runs on both Ctrl+Shift+Z and Ctrl+Y, whatever the platform requires win.command("edit.redo")',
    ).getShortcuts();
    expect(chords).toContain("mod+shift+z");
    expect(chords).toContain("mod+y");
    expect(chords[0]).toBe(standardChord("redo"));
    const press = (key: string, shift: boolean) =>
      host.renderer.emit({
        type: "key",
        id: button.id,
        kind: "down",
        key,
        code: `Key${key.toUpperCase()}`,
        modifiers: { shift, ctrl: true, meta: false, alt: false },
        repeat: false,
        composing: false,
      });
    press("y", false);
    expect(log).toEqual(["redo"]);
    press("z", true);
    expect(log).toEqual(["redo", "redo"]);
  } finally {
    dispose();
  }
});

test("copy goes to the nearest ancestor that declares it", () => {
  const inner = new Button("Inner");
  const log: string[] = [];
  const outer = new Box().child(new Box().child(inner));
  outer.editOperations(["copy"]).onEditCommand((operation) => void log.push(`outer ${operation}`));
  const { win, focus, dispose } = setup(outer);
  try {
    win.editOperations(["copy"]).onEditCommand((operation) => void log.push(`win ${operation}`));
    focus(inner);
    expect(
      requiredFixtureValue(
        win.command("edit.copy"),
        'copy goes to the nearest ancestor that declares it requires win.command("edit.copy")',
      ).run(),
    ).toBe(true);
    expect(log).toEqual(["outer copy"]);
  } finally {
    dispose();
  }
});

test("with no declaring widget the command is disabled", () => {
  const button = new Button("Go");
  const { win, focus, enabled, dispose } = setup(button);
  try {
    focus(button);
    expect(enabled("copy")).toBe(false);
    expect(
      requiredFixtureValue(
        win.command("edit.copy"),
        'with no declaring widget the command is disabled requires win.command("edit.copy")',
      ).run(),
    ).toBe(false);
  } finally {
    dispose();
  }
});

test("the window is the fallback", () => {
  const button = new Button("Go");
  const log: string[] = [];
  const { win, focus, enabled, dispose } = setup(button);
  try {
    expect(enabled("undo")).toBe(false);
    win.editOperations(["undo"]).onEditCommand((operation) => void log.push(operation));
    // With the focus on a plain button, and with nothing focused yet.
    expect(enabled("undo")).toBe(true);
    focus(button);
    expect(enabled("undo")).toBe(true);
    requiredFixtureValue(
      win.command("edit.undo"),
      'the window is the fallback requires win.command("edit.undo")',
    ).run();
    expect(log).toEqual(["undo"]);
  } finally {
    dispose();
  }
});

test("enablement follows the focus and the declared operations", () => {
  const inside = new Button("Inside");
  const outside = new Button("Outside");
  const panel = new Box().child(inside).editOperations(["copy"]);
  const { focus, enabled, dispose } = setup(panel, outside);
  try {
    focus(inside);
    expect(enabled("copy")).toBe(true);
    focus(outside);
    expect(enabled("copy")).toBe(false);
    focus(inside);
    expect(enabled("copy")).toBe(true);
    panel.editOperations([]);
    expect(enabled("copy")).toBe(false);
  } finally {
    dispose();
  }
});

test("an Input with a selection offers cut and copy, and copies through the clipboard", async () => {
  bindClipboard();
  const input = new Input();
  const { inputs, focus, enabled, win, dispose } = setup(input);
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    expect(enabled("cut")).toBe(false);
    expect(enabled("copy")).toBe(false);
    expect(enabled("paste")).toBe(true);
    expect(enabled("undo")).toBe(true);
    expect(enabled("select-all")).toBe(true);
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    expect(enabled("cut")).toBe(true);
    expect(enabled("copy")).toBe(true);
    requiredFixtureValue(
      win.command("edit.copy"),
      'an Input with a selection offers cut and copy, and copies through the clipboard requires win.command("edit.copy")',
    ).run();
    await settle();
    expect(clipboard.text).toBe("hello");
    // Cut removes the text once the clipboard took it, as one undo step.
    requiredFixtureValue(
      win.command("edit.cut"),
      'an Input with a selection offers cut and copy, and copies through the clipboard requires win.command("edit.cut")',
    ).run();
    await settle();
    expect(input.getValue()).toBe("");
    requiredFixtureValue(
      win.command("edit.undo"),
      'an Input with a selection offers cut and copy, and copies through the clipboard requires win.command("edit.undo")',
    ).run();
    expect(input.getValue()).toBe("hello");
    // Paste inserts what the clipboard holds.
    clipboard.text = "XY";
    requiredFixtureValue(
      win.command("edit.select-all"),
      'an Input with a selection offers cut and copy, and copies through the clipboard requires win.command("edit.select-all")',
    ).run();
    requiredFixtureValue(
      win.command("edit.paste"),
      'an Input with a selection offers cut and copy, and copies through the clipboard requires win.command("edit.paste")',
    ).run();
    await settle();
    expect(input.getValue()).toBe("XY");
  } finally {
    dispose();
  }
});

test("a password is not copied, and what it was is not brought back", async () => {
  bindClipboard();
  const input = new Input().type("password");
  const { inputs, focus, enabled, dispose } = setup(input);
  const press = (key: string, shift = false) =>
    inputs.editing(input.id, {
      input: {
        type: "key",
        key,
        modifiers: { shift, ctrl: true, alt: false, meta: false },
        platform: "other",
      },
    });
  const offered = () =>
    ["undo", "redo", "cut", "copy", "paste", "select-all"].filter((each) => enabled(each));
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "secret" } });
    expect(offered()).toEqual(["paste", "select-all"]);
    press("a");
    expect(press("c").clipboard).toBeNull();
    expect(press("x").clipboard).toBeNull();
    expect(inputs.editing(input.id, { input: { type: "copy" } }).result).toEqual({
      type: "string",
      value: "",
    });
    press("z");
    expect(input.getValue()).toBe("secret");
    // Taken out by the program.
    input.value("");
    press("z");
    press("z", true);
    expect(input.getValue()).toBe("");
    // The next question is one whose answer is shown.
    inputs.editing(input.id, { input: { type: "text", text: "secret" } });
    input.type("text").value("");
    press("z");
    expect(input.getValue()).toBe("");
    inputs.editing(input.id, { input: { type: "text", text: "shown" } });
    expect(enabled("undo")).toBe(true);
    press("a");
    expect(offered()).toContain("copy");
    // Shown, and hidden again.
    input.type("password");
    expect(offered()).toEqual(["paste", "select-all"]);
    await settle();
    expect(clipboard.writes).toBe(0);
  } finally {
    dispose();
  }
});

test("a read-only Input offers copy only", () => {
  bindClipboard();
  const input = new Input().value("hello").readOnly();
  const { inputs, focus, enabled, dispose } = setup(input);
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    expect(enabled("copy")).toBe(true);
    expect(enabled("cut")).toBe(false);
    expect(enabled("paste")).toBe(false);
    expect(enabled("undo")).toBe(false);
    expect(enabled("redo")).toBe(false);
  } finally {
    dispose();
  }
});

test("without a clipboard a command can reach, Copy, Cut and Paste are not offered", () => {
  const input = new Input();
  const { inputs, focus, enabled, dispose } = setup(input);
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    expect(enabled("copy")).toBe(false);
    expect(enabled("cut")).toBe(false);
    expect(enabled("paste")).toBe(false);
    expect(enabled("undo")).toBe(true);
  } finally {
    dispose();
  }
});

/** A key press through the environment's whole route: the focused widget's
 *  handlers, bubbling to the window, then the renderer's default. */
function routeKey(inputs: ReturnType<typeof setup>["inputs"], key: string, ctrl = true) {
  let suppressed = false;
  let stopped = false;
  const result = inputs.key({
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl,
    meta: false,
    inText: true,
    composing: false,
    preventDefault: () => void (suppressed = true),
    stopPropagation: () => void (stopped = true),
    consume: () => void (suppressed = stopped = true),
  });
  return { result, suppressed, stopped };
}

test("⌘C in a focused Input runs once, in the field, not the window's Copy", () => {
  bindClipboard();
  const input = new Input();
  const button = new Button("Go");
  const { host, inputs, focus, win, dispose } = setup(input, button);
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    let runs = 0;
    requiredFixtureValue(
      win.command("edit.copy"),
      '⌘C in a focused Input runs once, in the field, not the window\'s Copy requires win.command("edit.copy")',
    ).onRun(() => void runs++);
    const pressed = routeKey(inputs, "c");
    expect(runs).toBe(0);
    // Nothing stopped or cancelled the key: a DOM editor's own listeners
    // (CodeMirror's, a native field's copy) still hear it.
    expect(pressed.stopped).toBe(false);
    expect(pressed.suppressed).toBe(false);
    // The key went on to the field's own editing (the renderer default).
    expect(host.renderer.keyDefaults.map((entry) => entry.id)).toEqual([input.id]);
    // The control: a widget that declares Copy but does not answer the key
    // itself gets it through the window's chord, once.
    win.editOperations(["copy"]).onEditCommand(() => {});
    focus(button);
    routeKey(inputs, "c");
    expect(runs).toBe(1);
  } finally {
    dispose();
  }
});

test("a command's tool button leaves the focus on the Input it acts on", () => {
  bindClipboard();
  const input = new Input();
  const holder = new Box();
  const { host, inputs, focus, win, enabled, dispose } = setup(input, holder);
  try {
    const button = requiredFixtureValue(
      win.command("edit.copy"),
      'a command\'s tool button leaves the focus on the Input it acts on requires win.command("edit.copy")',
    ).toolButton();
    holder.child(button);
    expect(widgetKernel(button).state.control.pressFocus).toBe("keep");
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    const requests = host.renderer.focusRequests.length;
    const pointer = (phase: "down" | "up") =>
      inputs.button({
        type: "button-pointer",
        id: button.id,
        operation: 1,
        phase,
        inside: true,
        sample: {
          pointerId: 1,
          pointerType: "mouse",
          primary: true,
          button: 0,
          buttons: phase === "down" ? 1 : 0,
          clientX: 1,
          clientY: 1,
          bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        },
      });
    pointer("down");
    pointer("up");
    expect(host.renderer.focusRequests.length).toBe(requests);
    const scope = inputRoutingScopeFor(host.environment);
    expect(scope.focus.current()?.id).toBe(input.id);
    expect(enabled("copy")).toBe(true);
  } finally {
    dispose();
  }
});

test("the focus moving to another window (the palette's field) leaves the commands on the Input", () => {
  bindClipboard();
  const input = new Input();
  const { host, inputs, focus, enabled, dispose } = setup(input);
  try {
    focus(input);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    inputs.editing(input.id, { input: { type: "select", anchor: 0, focus: 5 } });
    expect(enabled("copy")).toBe(true);
    const other = new Button("Elsewhere");
    const second = new Window({ frame: { name: "edit-commands-other" } }).child(other);
    host.environment.mount(second);
    second.visible(true).activate();
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "the focus moving to another window (the palette's field) leaves the commands on the Input requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: other.id, focused: true });
    expect(inputRoutingScopeFor(host.environment).focus.current()?.id).toBe(other.id);
    expect(enabled("copy")).toBe(true);
  } finally {
    dispose();
  }
});

test("a chord that names Shift beats one without it", () => {
  const button = new Button("Go");
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "edit-shift" } }).child(button);
  host.environment.mount(win);
  win.visible(true).activate();
  const log: string[] = [];
  const redo = new Command("r", "Redo").shortcut("mod+shift+z").onRun(() => void log.push("redo"));
  win.addCommand(new Command("u", "Undo").shortcut("mod+z").onRun(() => void log.push("undo")));
  win.addCommand(redo);
  const press = (shift: boolean) =>
    host.renderer.emit({
      type: "key",
      id: button.id,
      kind: "down",
      key: "z",
      code: "KeyZ",
      modifiers: { shift, ctrl: true, meta: false, alt: false },
      repeat: false,
      composing: false,
    });
  try {
    press(true);
    press(false);
    expect(log).toEqual(["redo", "undo"]);
    // Nothing to redo: Shift+Ctrl+Z still never undoes.
    redo.enabled(false);
    press(true);
    expect(log).toEqual(["redo", "undo"]);
  } finally {
    host.environment.dispose();
  }
});

test("standard Redo takes Ctrl+Shift+Z and Ctrl+Y on non-Mac platforms", () => {
  const button = new Button("Go");
  const { host, win, focus, dispose } = setup(button);
  const log: string[] = [];
  try {
    win.editOperations(["undo", "redo"]).onEditCommand((operation) => void log.push(operation));
    focus(button);
    for (const [key, code, shift] of [
      ["z", "KeyZ", true],
      ["y", "KeyY", false],
    ] as const)
      host.renderer.emit({
        type: "key",
        id: button.id,
        kind: "down",
        key,
        code,
        modifiers: { shift, ctrl: true, meta: false, alt: false },
        repeat: false,
        composing: false,
      });
    expect(log).toEqual(["redo", "redo"]);
  } finally {
    dispose();
  }
});

test("a natively edited field (the DOM's) offers Copy, Cut, Paste and Select All, but not Undo", async () => {
  bindClipboard();
  // The DOM renderer's executors: its text fields are native inputs.
  const renderer = new RecordingRenderer({
    keyboardDelivery: "direct",
    tabExecutor: "shared",
    buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
    checkExecutor: {
      checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
      radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
    },
    sliderExecutor: { pointer: "shared", key: "shared" },
    editingExecutor: "native-peer",
    scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
  });
  // The native field's selection, as the renderer reads it.
  let selection: TextSelection | null = null;
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, request) => {
    if (request.type === "read-text-selection") return { type: "text-selection", selection };
    if (request.type === "set-text-selection") selection = request.selection;
    return command(tree, request);
  };
  const keyboard = new UiKeyboard();
  const scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light" as const,
          reducedMotion: true,
        }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
      fonts: { ready: async () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      keyboard.dispose();
      scheduler.dispose();
    },
  );
  const input = new Input().value("hello");
  const win = new Window({ frame: { name: "edit-native" } }).child(input);
  environment.mount(win);
  win.visible(true).activate();
  const remove = addEditCommands(win);
  const enabled = (operation: string) =>
    requiredFixtureValue(
      win.command(`edit.${operation}`),
      "a natively edited field (the DOM's) offers Copy, Cut, Paste and Select All, but not Undo requires win.command(`edit.${operation}`)",
    ).isEnabled();
  try {
    selection = { start: 0, end: 5 };
    requiredFixtureValue(
      renderer.mounts.at(-1),
      "a natively edited field (the DOM's) offers Copy, Cut, Paste and Select All, but not Undo requires renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: input.id, focused: true });
    expect(enabled("copy")).toBe(true);
    expect(enabled("cut")).toBe(true);
    expect(enabled("paste")).toBe(true);
    expect(enabled("select-all")).toBe(true);
    // The field keeps its own history: Undo is nobody's here, not even a
    // window that declares one (that would undo the document, not the field).
    win.editOperations(["undo", "redo"]);
    expect(enabled("undo")).toBe(false);
    expect(enabled("redo")).toBe(false);
    requiredFixtureValue(
      win.command("edit.copy"),
      'a natively edited field (the DOM\'s) offers Copy, Cut, Paste and Select All, but not Undo requires win.command("edit.copy")',
    ).run();
    await settle();
    expect(clipboard.text).toBe("hello");
    selection = { start: 1, end: 3 };
    requiredFixtureValue(
      win.command("edit.cut"),
      'a natively edited field (the DOM\'s) offers Copy, Cut, Paste and Select All, but not Undo requires win.command("edit.cut")',
    ).run();
    await settle();
    expect(clipboard.text).toBe("el");
    expect(input.getValue()).toBe("hlo");
    clipboard.text = "XY";
    selection = { start: 3, end: 3 };
    requiredFixtureValue(
      win.command("edit.paste"),
      'a natively edited field (the DOM\'s) offers Copy, Cut, Paste and Select All, but not Undo requires win.command("edit.paste")',
    ).run();
    await settle();
    expect(input.getValue()).toBe("hloXY");
    requiredFixtureValue(
      win.command("edit.select-all"),
      'a natively edited field (the DOM\'s) offers Copy, Cut, Paste and Select All, but not Undo requires win.command("edit.select-all")',
    ).run();
    expect(selection).toEqual({ start: 0, end: 5 });
    input.password();
    expect([enabled("cut"), enabled("copy"), enabled("paste")]).toEqual([false, false, true]);
    input.password(false);
    expect(enabled("copy")).toBe(true);
    // An empty field has nothing to copy.
    input.value("");
    expect(enabled("copy")).toBe(false);
  } finally {
    remove();
    environment.dispose();
  }
});

test("a focused field's history owns Undo: the window's Undo waits until the focus leaves it", () => {
  const input = new Input();
  const button = new Button("Go");
  const { win, inputs, focus, enabled, dispose } = setup(input, button);
  try {
    const log: string[] = [];
    win.editOperations(["undo"]).onEditCommand((operation) => void log.push(`win ${operation}`));
    focus(input);
    // Nothing typed yet: the field has nothing to undo, and the window's
    // document Undo is not reachable from inside it.
    expect(enabled("undo")).toBe(false);
    inputs.editing(input.id, { input: { type: "text", text: "hello" } });
    expect(enabled("undo")).toBe(true);
    requiredFixtureValue(
      win.command("edit.undo"),
      "a focused field's history owns Undo: the window's Undo waits until the focus leaves it requires win.command(\"edit.undo\")",
    ).run();
    expect(input.getValue()).toBe("");
    expect(log).toEqual([]);
    focus(button);
    expect(enabled("undo")).toBe(true);
    requiredFixtureValue(
      win.command("edit.undo"),
      "a focused field's history owns Undo: the window's Undo waits until the focus leaves it requires win.command(\"edit.undo\")",
    ).run();
    expect(log).toEqual(["win undo"]);
  } finally {
    dispose();
  }
});

test("Undo and Redo fall back to the window's UndoHistory, beside the window's own edit operations", () => {
  const { win, enabled, dispose } = setup(new Button("Go"));
  try {
    const asked: string[] = [];
    // The window declares its own Select All; its history serves Undo/Redo.
    win.editOperations(["select-all"]).onEditCommand((op) => void asked.push(`own ${op}`));
    const history = new UndoHistory()
      .timeline({ steps: [{ id: 1, label: "Add" }], position: 1 })
      .onUndo(() => void asked.push("undo"))
      .onRedo(() => void asked.push("redo"));
    expect(enabled("undo")).toBe(false);
    win.undoHistory(history);
    expect([enabled("undo"), enabled("redo"), enabled("select-all")]).toEqual([true, false, true]);
    requiredFixtureValue(
      win.command("edit.undo"),
      "Undo and Redo fall back to the window's UndoHistory, beside the window's own edit operations requires win.command(\"edit.undo\")",
    ).run();
    requiredFixtureValue(
      win.command("edit.select-all"),
      "Undo and Redo fall back to the window's UndoHistory, beside the window's own edit operations requires win.command(\"edit.select-all\")",
    ).run();
    expect(asked).toEqual(["undo", "own select-all"]);
    history.timeline({ steps: [{ id: 1, label: "Add" }], position: 0 });
    expect([enabled("undo"), enabled("redo")]).toEqual([false, true]);
    // A window that takes Undo itself keeps it.
    win.editOperations(["undo"]);
    requiredFixtureValue(
      win.command("edit.undo"),
      "Undo and Redo fall back to the window's UndoHistory, beside the window's own edit operations requires win.command(\"edit.undo\")",
    ).run();
    expect(asked.at(-1)).toBe("own undo");
    // A history whose steps cannot be used takes nothing.
    win.editOperations([]);
    history.timeline({ steps: [{ id: 1, label: "Add" }], position: 1, enabled: false });
    expect(enabled("undo")).toBe(false);
  } finally {
    dispose();
  }
});
