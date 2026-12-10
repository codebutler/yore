import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildWasm4View } from "./view.ts";
import { createWasm4Driver } from "./wasm4-window.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

function build() {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "wasm4-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "wasm4-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  const view = buildWasm4View(root);
  createWasm4Driver(view, root);
  return { win: root, view, renderer };
}

test("WASM-4 declares its commands, the title list and the toolbar default", () => {
  const { win } = build();
  const spec: Array<[string, string, string | null, string[], string]> = [
    ["wasm4.open", "Open Cartridge…", "folder", ["mod+o"], "File"],
    ["wasm4.launcher", "Back to Launcher", "arrow-left", [], "File"],
    // Text buttons before; no glyph, so the toolbar still shows the word.
    ["wasm4.save-state", "Save", null, ["2"], "Game"],
    ["wasm4.load-state", "Load", null, ["4"], "Game"],
    ["wasm4.restart", "Restart", null, ["r"], "Game"],
    ["wasm4.screenshot", "Save Screenshot…", null, [], "File"],
    ["wasm4.import-disk", "Import Disk…", null, [], "Disk"],
    ["wasm4.export-disk", "Export Disk…", null, [], "Disk"],
    ["wasm4.clear-disk", "Clear Disk…", null, [], "Disk"],
    ["wasm4.host-netplay", "Host Netplay", null, [], "Netplay"],
    ["wasm4.join-netplay", "Join Netplay…", null, [], "Netplay"],
    ["wasm4.leave-netplay", "Leave Netplay", null, [], "Netplay"],
  ];
  for (const [id, label, icon, chords, group] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "WASM-4 declares its commands, the title list and the toolbar default requires win.command(id)",
    );
    expect([
      id,
      command.getLabel(),
      command.getIcon(),
      command.getShortcuts(),
      command.getGroup(),
    ]).toEqual([id, label, icon, chords, group]);
  }
  expect(win.getTitleCommands()).toEqual([
    "wasm4.open",
    "wasm4.screenshot",
    "separator",
    "wasm4.import-disk",
    "wasm4.export-disk",
    "wasm4.clear-disk",
    "separator",
    "wasm4.host-netplay",
    "wasm4.join-netplay",
    "wasm4.leave-netplay",
  ]);
  expect(win.toolbarEntries()).toEqual([
    "wasm4.open",
    "wasm4.launcher",
    "separator",
    "wasm4.save-state",
    "wasm4.load-state",
    "wasm4.restart",
  ]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
});

test("only Open is available until a cartridge is playing", () => {
  const { win } = build();
  const enabled = win
    .commands()
    .filter((c) => c.isEnabled())
    .map((c) => c.id);
  expect(enabled).toContain("wasm4.open");
  for (const id of [
    "wasm4.launcher",
    "wasm4.save-state",
    "wasm4.load-state",
    "wasm4.restart",
    "wasm4.screenshot",
    "wasm4.import-disk",
    "wasm4.export-disk",
    "wasm4.clear-disk",
    "wasm4.host-netplay",
    "wasm4.join-netplay",
    "wasm4.leave-netplay",
  ])
    expect([id, enabled.includes(id)]).toEqual([id, false]);
});

test("a key the game maps never reaches the plain-key commands", () => {
  const { win, view, renderer } = build();
  const load = requiredFixtureValue(
    win.command("wasm4.load-state"),
    'a key the game maps never reaches the plain-key commands requires win.command("wasm4.load-state")',
  );
  load.enabled(true);
  let runs = 0;
  load.onRun(() => void runs++);
  // A renderer marks a press "in a local control" when the focused control
  // claims its key (`interactions.localKeys`; no list claims every key), and
  // a plain-key command then steps aside.
  const { interactions } = view.console.state;
  const press = (key: string, code: string) =>
    renderer.emit({
      type: "key",
      id: view.console.id,
      kind: "down",
      inText: false,
      inLocalControl:
        interactions.keyboard === true &&
        (interactions.localKeys === undefined || interactions.localKeys.includes(key)),
      key,
      code,
      modifiers: { shift: false, ctrl: false, meta: false, alt: false },
      repeat: false,
      composing: false,
    });
  // Numpad4 reports key "4" and is player 3's Left: the game keeps it.
  press("4", "Numpad4");
  expect(runs).toBe(0);
  // Digit4 maps to nothing in the game, so the command runs once, with the
  // console focused, as main's canvas-scoped 2/4/R keys did.
  press("4", "Digit4");
  expect(runs).toBe(1);
});

test("the window keeps its exact body size; the strip is frame chrome", () => {
  // The strip sits between the titlebar and the body, so the 1:1 body of
  // contentWidth x contentHeight is unaffected (sdk/gui/internal/widgets/
  // window-toolbar.test.ts "contentWidth stays exact with a strip" measures it).
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).toContain('aspectBody: "1/1"');
  expect(source).toContain("contentWidth: 480");
  expect(source).toContain("contentHeight: 480");
  expect(source).not.toMatch(/\bwidth:|\bheight:/);
});

test("the old overlay buttons and the app's titlebar menu are gone", () => {
  const view = readFileSync(new URL("./view.ts", import.meta.url), "utf8");
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const player = readFileSync(new URL("./player.ts", import.meta.url), "utf8");
  for (const gone of ['"Files…"', "Open from Files", "stateControls", "backButton"])
    expect([gone, view.includes(gone)]).toEqual([gone, false]);
  expect(index).not.toMatch(/extraMenuItems|titleMenu/);
  expect(player).not.toMatch(/Digit2|Digit4|KeyR/);
});
