import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { loadAll } from "./store.ts";
import { buildCardsView } from "./view.ts";

// The view loads the address book from the VFS as it builds.
let releaseFiles = () => {};
let fixtureVfs: ReturnType<typeof createNativeVfs>;
let fixtureDirectory: string;
beforeEach(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), "yore-cards-commands-"));
  fixtureVfs = createNativeVfs({ rootDirectory: fixtureDirectory, catalog: {} });
  await fixtureVfs.init();
  releaseFiles = bindFileSystem({
    ...applicationVfs(fixtureVfs),
    invalidate: fixtureVfs.invalidate,
  });
});
afterEach(async () => {
  releaseFiles();
  await fixtureVfs.dispose();
  await rm(fixtureDirectory, { recursive: true, force: true });
});

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "cards-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "cards-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

test("Cards declares its commands, an empty title list and the old toolbar as default", async () => {
  const win = recordingWindow();
  const view = buildCardsView(win);
  const spec: Array<[string, string, string | null, string[]]> = [
    ["cards.previous", "Previous Card", "chevron-left", ["pageup", "["]],
    ["cards.next", "Next Card", "chevron-right", ["pagedown", "]"]],
    ["cards.add", "Add Card", null, []],
    ["cards.delete", "Delete Card", null, []],
  ];
  for (const [id, label, icon, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Cards declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      label,
      icon,
      chords,
    ]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "cards.previous",
    "cards.next",
    "cards.jump",
    "flexible-space",
    "cards.add",
    "cards.delete",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["cards.jump"]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  // Let the view's address-book load land before its widgets go.
  await loadAll();
  await new Promise((resolve) => setTimeout(resolve, 0));
  view.dispose();
});
