import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { vfsAppDataFolder } from "../../sdk/system/files/internal/vfs-folders.ts";
import { buildOmniaView } from "./view.ts";

// Home asks whether the corpus disc is installed (a VFS stat); an empty
// desktop filesystem answers "no" without a real VFS.
let unbind = () => {};
beforeAll(() => {
  unbind = bindFileSystem({
    stat: () => fixturePromise(() => null),
    appDataFolder: vfsAppDataFolder,
    invalidate() {},
  } as unknown as FileSystemHost);
});
afterAll(() => {
  unbind();
});

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "omnia-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "omnia-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

test("Omnia declares its navigation commands, an empty title list and the old toolbar", () => {
  const win = recordingWindow();
  const view = buildOmniaView(win);
  const spec: Array<[string, string, string[]]> = [
    ["omnia.back", "Back", ["mod+["]],
    ["omnia.forward", "Forward", ["mod+]"]],
    ["omnia.home", "Home", ["mod+shift+h"]],
  ];
  for (const [id, label, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Omnia declares its navigation commands, an empty title list and the old toolbar requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getShortcuts()]).toEqual([id, label, chords]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "omnia.back",
    "omnia.forward",
    "omnia.home",
    "omnia.search",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["omnia.search"]);
  // Alt chords pass through the search field, so none is bound; one command per chord.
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
  const win = recordingWindow();
  const view = buildOmniaView(win);
  expect(
    requiredFixtureValue(
      win.command("omnia.back"),
      'Back and Forward start disabled; Home is always available requires win.command("omnia.back")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("omnia.forward"),
      'Back and Forward start disabled; Home is always available requires win.command("omnia.forward")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("omnia.home"),
      'Back and Forward start disabled; Home is always available requires win.command("omnia.home")',
    ).isEnabled(),
  ).toBe(true);
  view.dispose();
});
