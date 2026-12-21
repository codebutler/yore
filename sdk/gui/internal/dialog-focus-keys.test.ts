// Dialog initial focus, Escape fallback, and multi-line Ctrl/Cmd+Enter in the
// widget kernel (form-into-window Slice 1).

import { afterEach, describe, expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { windowSystem, type WindowPresentationKind } from "./window-system.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { Input } from "./widgets/input.ts";
import { TextArea } from "./widgets/text-area.ts";
import { Window } from "./widgets/window.ts";
import { Text } from "./widgets/text.ts";

const key = (name: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  kind: "down",
  key: name,
  code: name,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
  ...extra,
});

function createDirectHost() {
  const renderer = new RecordingRenderer({
    keyboardDelivery: "direct",
    tabExecutor: "shared",
    buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
    checkExecutor: {
      checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
      radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
    },
    sliderExecutor: { pointer: "shared", key: "shared" },
    editingExecutor: "shared",
    scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
  });
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 1024, height: 720, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: () => Promise.reject(new Error("No assets")),
      },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      scheduler.dispose();
      keyboard.dispose();
    },
  );
  const focusedId = () => inputRoutingScopeFor(environment).focus.current()?.id ?? null;
  const lastFocusRequestId = () => renderer.focusRequests.at(-1)?.id ?? null;
  return { environment, renderer, scheduler, focusedId, lastFocusRequestId };
}

describe("dialog initial focus and keys in the kernel", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function mountPresentedWindow(
    win: Window,
    presentation: WindowPresentationKind,
    options: {
      host?: ReturnType<typeof createDirectHost>;
      lead?: boolean;
      beforeVisible?: () => void;
    } = {},
  ) {
    const ownHost = !options.host;
    const host = options.host ?? createDirectHost();
    windowSystem(win).setPresentation(presentation);
    const root = host.environment.mount(win);
    const mount = host.renderer.mounts.at(-1);
    if (!mount) throw new Error("expected mount");
    options.beforeVisible?.();
    if (options.lead !== false) windowSystem(win).selectInputLead(true);
    windowSystem(win).applyFrameState({ visible: true });
    host.scheduler.flush();
    cleanups.push(() => {
      win.dispose();
      root.dispose();
      if (ownHost) host.environment.dispose();
    });
    return { host, root, inputs: mount.inputs };
  }

  test("dialog focuses first eligible text field and selects its text (Rule 3)", () => {
    const disabledField = new Input().value("skip").enabled(false);
    const nameField = new Input().value("hello");
    const secondField = new Input().value("world");
    const ok = new Button("OK").defaultButton(true);
    const win = new Window().child(new Box().children([disabledField, nameField, secondField, ok]));
    const { host } = mountPresentedWindow(win, "sheet");
    expect(host.lastFocusRequestId()).toBe(nameField.id);
    const selectionCmd = host.renderer.commands.find(
      (cmd) => cmd.type === "set-text-selection" && cmd.id === nameField.id,
    );
    expect(selectionCmd).toEqual({
      type: "set-text-selection",
      id: nameField.id,
      selection: { start: 0, end: 5 },
    });
  });

  test("dialog focuses first eligible text-area when no text-field precedes it (Rule 3)", () => {
    const area = new TextArea().value("notes");
    const ok = new Button("OK").defaultButton(true);
    const win = new Window().child(new Box().children([area, ok]));
    const { host } = mountPresentedWindow(win, "modal");
    expect(host.lastFocusRequestId()).toBe(area.id);
  });

  test("dialog with no text field focuses the default button, not Cancel (Rule 4)", () => {
    const cancel = new Button("Cancel").cancelButton(true);
    const ok = new Button("OK").defaultButton(true);
    const win = new Window().child(new Box().children([cancel, ok]));
    const { host } = mountPresentedWindow(win, "modal");
    expect(host.lastFocusRequestId()).toBe(ok.id);
  });

  test("disabled default button is skipped and leaves focus unset (Rule 5)", () => {
    const cancel = new Button("Cancel").cancelButton(true);
    const ok = new Button("OK").defaultButton(true).enabled(false);
    const win = new Window().child(new Box().children([cancel, ok]));
    const { host } = mountPresentedWindow(win, "sheet");
    expect(host.lastFocusRequestId()).toBeNull();
  });

  test("explicit Window.initialFocus wins over held Load focus, text fields, and default button (Rule 1)", () => {
    const first = new Input().value("first");
    const second = new Input().value("second");
    const target = new Button("Pick Me");
    const ok = new Button("OK").defaultButton(true);
    const win = new Window()
      .initialFocus(target)
      .child(new Box().children([first, second, target, ok]));
    const { host } = mountPresentedWindow(win, "sheet", {
      beforeVisible: () => {
        second.focus();
      },
    });
    expect(host.lastFocusRequestId()).toBe(target.id);
  });

  test("ineligible explicit initialFocus falls through to held Load focus (Rule 2)", () => {
    const hiddenTarget = new Button("Hidden").enabled(false);
    const first = new Input().value("first");
    const second = new Input().value("second");
    const win = new Window()
      .initialFocus(hiddenTarget)
      .child(new Box().children([hiddenTarget, first, second]));
    const { host } = mountPresentedWindow(win, "sheet", {
      beforeVisible: () => {
        second.focus();
      },
    });
    expect(host.lastFocusRequestId()).toBe(second.id);
  });

  test("held Load focus wins over default text field rule (Rule 2 > Rule 3)", () => {
    const first = new Input().value("first");
    const second = new Input().value("second");
    const win = new Window().child(new Box().children([first, second]));
    const { host } = mountPresentedWindow(win, "modal", {
      beforeVisible: () => {
        second.focus();
      },
    });
    expect(host.lastFocusRequestId()).toBe(second.id);
  });

  test("ordinary window focuses nothing by default, but honors explicit initialFocus", () => {
    const field = new Input().value("abc");
    const ok = new Button("OK").defaultButton(true);
    const plain = new Window().child(new Box().children([field, ok]));
    const { host: h1 } = mountPresentedWindow(plain, "window");
    expect(h1.lastFocusRequestId()).toBeNull();

    const target = new Input().value("explicit");
    const withExplicit = new Window().initialFocus(target).child(new Box().children([target]));
    const { host: h2 } = mountPresentedWindow(withExplicit, "window");
    expect(h2.lastFocusRequestId()).toBe(target.id);
  });

  test("dialog shown without leading does not steal focus from a leading window", () => {
    const host = createDirectHost();
    cleanups.push(() => {
      host.environment.dispose();
    });
    const leaderField = new Input().value("leader");
    const leader = new Window().initialFocus(leaderField).child(leaderField);
    const { inputs: leaderInputs } = mountPresentedWindow(leader, "window", { host, lead: true });
    leaderInputs.observeFocus({ id: leaderField.id, focused: true });
    expect(host.focusedId()).toBe(leaderField.id);

    const before = host.renderer.focusRequests.length;
    const dialogField = new Input().value("dialog");
    const dialog = new Window().child(dialogField);
    windowSystem(dialog).setPresentation("modal");
    const dialogRoot = host.environment.mount(dialog);
    cleanups.push(() => {
      dialog.dispose();
      dialogRoot.dispose();
    });
    // Keep leader as the input lead (direct-delivery RecordingRenderer
    // auto-selects the newly mounted root as lead unless told otherwise).
    windowSystem(leader).selectInputLead(true);
    windowSystem(dialog).applyFrameState({ visible: true });
    host.scheduler.flush();
    expect(host.renderer.focusRequests.length).toBe(before);
    expect(host.focusedId()).toBe(leaderField.id);
    // Once the dialog becomes lead, its initial focus lands.
    windowSystem(dialog).selectInputLead(true);
    host.scheduler.flush();
    expect(host.lastFocusRequestId()).toBe(dialogField.id);
  });

  test("Escape in a dialog with no cancel button presses the close box, even with nothing focused", () => {
    let closed = 0;
    const win = new Window().child(new Text("Empty modal")).onCloseRequest(() => {
      closed++;
    });
    const { host, inputs } = mountPresentedWindow(win, "modal");
    expect(host.focusedId()).toBeNull();
    inputs.key(key("Escape"));
    expect(closed).toBe(1);
  });

  test("Escape in a dialog with a cancel button activates Cancel instead of the close box", () => {
    const events: string[] = [];
    const cancel = new Button("Cancel")
      .cancelButton(true)
      .onClick(() => void events.push("cancel"));
    const win = new Window().child(cancel).onCloseRequest(() => {
      events.push("close-box");
    });
    const { inputs } = mountPresentedWindow(win, "sheet");
    inputs.key(key("Escape"));
    expect(events).toEqual(["cancel"]);
  });

  test("Escape in a dialog with noClose does not press the close box", () => {
    let closed = 0;
    const win = new Window({ frame: { name: "locked", noClose: true } })
      .child(new Text("Locked modal"))
      .onCloseRequest(() => {
        closed++;
      });
    const { inputs } = mountPresentedWindow(win, "modal");
    inputs.key(key("Escape"));
    expect(closed).toBe(0);
  });

  test("Escape in an ordinary window with no cancel button does not press the close box", () => {
    let closed = 0;
    const win = new Window().child(new Text("Plain window")).onCloseRequest(() => {
      closed++;
    });
    const { inputs } = mountPresentedWindow(win, "window");
    inputs.key(key("Escape"));
    expect(closed).toBe(0);
  });

  test("Enter on a focused Cancel button presses Cancel, not Default", () => {
    const clicks: string[] = [];
    const ok = new Button("OK").defaultButton(true).onClick(() => void clicks.push("ok"));
    const cancel = new Button("Cancel")
      .cancelButton(true)
      .onClick(() => void clicks.push("cancel"));
    const win = new Window().child(new Box().children([cancel, ok]));
    const { inputs } = mountPresentedWindow(win, "modal");
    inputs.observeFocus({ id: cancel.id, focused: true });
    inputs.key(key("Enter"));
    expect(clicks).toEqual(["cancel"]);
  });

  test("Escape inside a focused CodeEditor closes an open completion before closing the dialog", () => {
    let closedDialog = 0;
    const editor = new CodeEditor().doc("System.");
    const win = new Window().child(editor).onCloseRequest(() => {
      closedDialog++;
    });
    const { host, inputs } = mountPresentedWindow(win, "sheet");
    inputs.observeFocus({ id: editor.id, focused: true });
    host.renderer.emit({ type: "code-editor-completion", id: editor.id, open: true });
    host.renderer.commandResults.push({
      type: "code-editor",
      result: { type: "boolean", value: true },
    });

    const first = inputs.key(key("Escape", { inText: true }));
    expect(first.response.type).toBe("consume");
    expect(closedDialog).toBe(0);
    expect(
      host.renderer.commands.some(
        (c) => c.type === "code-editor" && c.action.type === "close-completion",
      ),
    ).toBe(true);

    host.renderer.emit({ type: "code-editor-completion", id: editor.id, open: false });
    // Escape on a tab-consuming CodeEditor arms Escape-then-Tab rather than
    // closing the dialog; once focus leaves the editor, Escape closes it.
    inputs.key(key("Escape", { inText: true }));
    expect(closedDialog).toBe(0);
    inputs.observeFocus({ id: editor.id, focused: false });
    inputs.key(key("Escape"));
    expect(closedDialog).toBe(1);
  });
});
