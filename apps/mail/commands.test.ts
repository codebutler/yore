import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { DataTable, Input, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildMailView } from "./view.ts";
import { buildComposeView } from "./compose-view.ts";
import { Button } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "mail-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "mail-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function build(calls: string[]) {
  const renderer = new RecordingRenderer();
  const view = buildMailView(recordingWindow(renderer), {
    onCompose: () => calls.push("compose"),
    onReply: () => calls.push("reply"),
    onForward: () => calls.push("forward"),
    onDelete: () => calls.push("delete"),
    onInspectSignature: () => calls.push("signature"),
    onSelectFolder() {},
    onRowClick() {},
    onFromClick() {},
    onCopyAddress() {},
  });
  return { renderer, view, win: view.handle.root };
}

function press(
  renderer: RecordingRenderer,
  id: number,
  key: string,
  mods: Partial<Record<"shift" | "ctrl" | "meta" | "alt", boolean>> = {},
  inText = false,
) {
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

test("Mail declares its five commands, an empty title list and the old toolbar as default", () => {
  const { win, view } = build([]);
  const spec: Array<[string, string, string, string[]]> = [
    ["mail.compose", "New Message", "pen-square", ["mod+n"]],
    ["mail.reply", "Reply", "undo", ["mod+r"]],
    ["mail.forward", "Forward", "forward", []],
    ["mail.delete", "Delete", "delete", ["delete", "backspace"]],
    ["mail.view-signature", "View Signature", "lock", []],
  ];
  for (const [id, label, icon, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Mail declares its five commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      chords,
    ]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual(spec.map(([id]) => id));
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  view.dispose();
});

test("the four message commands follow the selection; Compose is always enabled", () => {
  const { win, view } = build([]);
  const message = ["mail.reply", "mail.forward", "mail.delete", "mail.view-signature"];
  expect(
    requiredFixtureValue(
      win.command("mail.compose"),
      'the four message commands follow the selection; Compose is always enabled requires win.command("mail.compose")',
    ).isEnabled(),
  ).toBe(true);
  expect(
    message.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "the four message commands follow the selection; Compose is always enabled requires win.command(id)",
      ).isEnabled(),
    ),
  ).toEqual([false, false, false, false]);
  view.handle.setSelected("a");
  expect(
    message.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "the four message commands follow the selection; Compose is always enabled requires win.command(id)",
      ).isEnabled(),
    ),
  ).toEqual([true, true, true, true]);
  view.handle.setSelected(null);
  expect(
    message.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "the four message commands follow the selection; Compose is always enabled requires win.command(id)",
      ).isEnabled(),
    ),
  ).toEqual([false, false, false, false]);
  view.handle.clearPreview();
  expect(
    requiredFixtureValue(
      win.command("mail.reply"),
      'the four message commands follow the selection; Compose is always enabled requires win.command("mail.reply")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("mail.compose"),
      'the four message commands follow the selection; Compose is always enabled requires win.command("mail.compose")',
    ).isEnabled(),
  ).toBe(true);
  view.dispose();
});

test("each chord runs its command once; a disabled one runs nothing", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const id = view.handle.root.id;
  press(renderer, id, "n", { ctrl: true });
  expect(calls).toEqual(["compose"]);
  calls.length = 0;
  // Nothing selected: Reply and Delete are disabled.
  press(renderer, id, "r", { ctrl: true });
  press(renderer, id, "Delete");
  expect(calls).toEqual([]);
  view.handle.setSelected("a");
  press(renderer, id, "r", { ctrl: true });
  press(renderer, id, "Delete");
  expect(calls).toEqual(["reply", "delete"]);
  view.dispose();
});

test("Delete typed into a text field is text, not a command", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const input = new Input();
  view.handle.root.child(input);
  view.handle.setSelected("a");
  press(renderer, input.id, "Delete", {}, true);
  expect(calls).toEqual([]);
  // The same key from the message list (not text) deletes.
  press(renderer, view.handle.root.id, "Delete");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});

test("Backspace (the Mac delete key) deletes too, and stays text in a field", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const input = new Input();
  view.handle.root.child(input);
  view.handle.setSelected("a");
  press(renderer, input.id, "Backspace", {}, true);
  expect(calls).toEqual([]);
  press(renderer, view.handle.root.id, "Backspace");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});

test("Delete reaches Mail while the message table has focus", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  view.handle.setSelected("a");
  const findTable = (node: typeof view.handle.root): DataTable | null => {
    if (node instanceof DataTable) return node;
    for (const child of node.childNodes) {
      const found = findTable(child as typeof view.handle.root);
      if (found) return found;
    }
    return null;
  };
  const table = requiredFixtureValue(
    findTable(view.handle.root),
    "Delete reaches Mail while the message table has focus requires findTable(view.root)",
  );
  press(renderer, table.id, "Delete");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});

function mailDescendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(mailDescendants)];
}

for (const route of ["compose", "reply", "send"] as const) {
  test(`Mail ${route} forwards native work to its GUI owner through disposal`, async () => {
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: `mail-${route}-completion` } });
    host.environment.mount(window);
    const { promise: completion, reject } = Promise.withResolvers<undefined>();
    const receivers: unknown[] = [];
    function action(this: unknown) {
      receivers.push(this);
      return completion;
    }
    const callbacks = {
      onCompose: action,
      onReply: action,
      onForward() {},
      onDelete() {},
      onInspectSignature() {},
      onSelectFolder() {},
      onRowClick() {},
      onFromClick() {},
      onCopyAddress() {},
    };
    const composeCallbacks = {
      onPickRecipient() {},
      onSubjectInput() {},
      onBodyInput() {},
      onDiscard() {},
      onSend: action,
    };
    if (route === "send") buildComposeView(window, composeCallbacks);
    else buildMailView(window, callbacks).handle.setSelected("message");
    windowSystem(window).reveal(false);
    window.setVisibility(true).activate();
    window.flush();
    const button =
      route === "send"
        ? requiredFixtureValue(
            mailDescendants(window).find(
              (node) => node instanceof Button && node.getText() === "Send",
            ),
            "Mail declares Send",
          )
        : requiredFixtureValue(
            window.command(`mail.${route}`),
            "Mail declares its message command",
          ).toolButton();
    if (route !== "send") window.child(button);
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
      expect(receivers).toEqual([
        route === "reply" ? undefined : route === "send" ? composeCallbacks : callbacks,
      ]);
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
      const failure = new Error(`Mail ${route} failed`);
      reject(failure);
      expect(await settled).toBe(failure);
    } finally {
      window.dispose();
      host.environment.dispose();
    }
  });
}
