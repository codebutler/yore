import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildHelpView } from "./view.ts";

// The Location field measures its crumbs to keep the last one in view;
// answer every measurement with an empty box.
class MeasuringRenderer extends RecordingRenderer {
  override command(...args: Parameters<RecordingRenderer["command"]>) {
    const result = super.command(...args);
    if (args[1].type !== "measure" || result.type !== "none") return result;
    return {
      type: "rect" as const,
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    };
  }
}

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "help-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new MeasuringRenderer(), "help-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function build() {
  const win = recordingWindow();
  const view = buildHelpView(win, { readText: async () => "" });
  return { win, view };
}

test("Help declares its commands, an empty title list and the old toolbar as default", () => {
  const { win, view } = build();
  const spec: Array<[string, string, string[]]> = [
    ["help.back", "Back", ["mod+["]],
    ["help.forward", "Forward", ["mod+]"]],
    ["help.home", "Home", ["mod+shift+h"]],
    ["help.language-typescript", "TypeScript", []],
    ["help.language-wren", "Wren", []],
  ];
  for (const [id, label, chords] of spec) {
    const command = win.command(id)!;
    expect([id, command.getLabel(), command.getShortcuts()]).toEqual([id, label, chords]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "help.back",
    "help.forward",
    "help.home",
    "help.locator",
    "help.language",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["help.locator", "help.language"]);
  // One command per chord; Alt chords stay out of the Index and Search fields.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect(chord.startsWith("alt+")).toBe(false);
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  view.dispose();
});

test("Back and Forward start disabled; Home is always available", () => {
  const { win, view } = build();
  expect(win.command("help.back")!.isEnabled()).toBe(false);
  expect(win.command("help.forward")!.isEnabled()).toBe(false);
  expect(win.command("help.home")!.isEnabled()).toBe(true);
  view.dispose();
});

test("the language switch and commands are offered on the Reference's pages only", async () => {
  const { win, view } = build();
  const item = () => win.toolbarItems().find((i) => i.id === "help.language")!;
  const ts = win.command("help.language-typescript")!;
  await view.navigate("welcome");
  expect([item().getContent(), ts.isEnabled()]).toEqual([null, false]);
  await view.navigate("ref");
  const shown = item().getContent();
  expect([shown === null, ts.isEnabled()]).toEqual([false, true]);
  // Another Reference page keeps the same switch.
  await view.navigate("ref:system/files");
  expect(item().getContent()).toBe(shown);
  await view.navigate("welcome");
  expect([item().getContent(), ts.isEnabled()]).toEqual([null, false]);
  view.dispose();
});

test("the language commands are radios that follow and set the reference language", async () => {
  const { win, view } = build();
  const ts = win.command("help.language-typescript")!;
  const wren = win.command("help.language-wren")!;
  expect([ts.getIndicator(), wren.getIndicator()]).toEqual(["radio", "radio"]);
  expect([ts.isChecked(), wren.isChecked()]).toEqual([true, false]);
  await view.navigate("ref");
  wren.run();
  expect([ts.isChecked(), wren.isChecked()]).toEqual([false, true]);
  ts.run();
  expect([ts.isChecked(), wren.isChecked()]).toEqual([true, false]);
  view.dispose();
});
