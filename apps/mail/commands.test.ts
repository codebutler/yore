import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { DataTable, Input, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildMailView } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "mail-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "mail-commands");
  root.own(() => mounted.unmount());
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
  return { renderer, view, win: view.root };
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
    const command = win.command(id)!;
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
  expect(win.command("mail.compose")!.isEnabled()).toBe(true);
  expect(message.map((id) => win.command(id)!.isEnabled())).toEqual([false, false, false, false]);
  view.setSelected("a");
  expect(message.map((id) => win.command(id)!.isEnabled())).toEqual([true, true, true, true]);
  view.setSelected(null);
  expect(message.map((id) => win.command(id)!.isEnabled())).toEqual([false, false, false, false]);
  view.clearPreview();
  expect(win.command("mail.reply")!.isEnabled()).toBe(false);
  expect(win.command("mail.compose")!.isEnabled()).toBe(true);
  view.dispose();
});

test("each chord runs its command once; a disabled one runs nothing", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const id = view.root.id;
  press(renderer, id, "n", { ctrl: true });
  expect(calls).toEqual(["compose"]);
  calls.length = 0;
  // Nothing selected: Reply and Delete are disabled.
  press(renderer, id, "r", { ctrl: true });
  press(renderer, id, "Delete");
  expect(calls).toEqual([]);
  view.setSelected("a");
  press(renderer, id, "r", { ctrl: true });
  press(renderer, id, "Delete");
  expect(calls).toEqual(["reply", "delete"]);
  view.dispose();
});

test("Delete typed into a text field is text, not a command", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const input = new Input();
  view.root.child(input);
  view.setSelected("a");
  press(renderer, input.id, "Delete", {}, true);
  expect(calls).toEqual([]);
  // The same key from the message list (not text) deletes.
  press(renderer, view.root.id, "Delete");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});

test("Backspace (the Mac delete key) deletes too, and stays text in a field", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  const input = new Input();
  view.root.child(input);
  view.setSelected("a");
  press(renderer, input.id, "Backspace", {}, true);
  expect(calls).toEqual([]);
  press(renderer, view.root.id, "Backspace");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});

test("Delete reaches Mail while the message table has focus", () => {
  const calls: string[] = [];
  const { renderer, view } = build(calls);
  view.setSelected("a");
  const findTable = (node: typeof view.root): DataTable | null => {
    if (node instanceof DataTable) return node;
    for (const child of node.childNodes) {
      const found = findTable(child as typeof view.root);
      if (found) return found;
    }
    return null;
  };
  const table = findTable(view.root)!;
  press(renderer, table.id, "Delete");
  expect(calls).toEqual(["delete"]);
  view.dispose();
});
