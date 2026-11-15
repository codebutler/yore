import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { providePainterWorkers } from "../../sdk/gui/internal/painter-workers.ts";
import { buildAtlasView } from "./view.ts";

// The map draws in a painter worker the desktop starts; a headless view gets a
// worker that never paints, which is all the commands need.
beforeAll(() => {
  providePainterWorkers(() => ({
    thread: {} as never,
    post() {},
    onMessage: () => () => {},
    onError: () => () => {},
    terminate() {},
  }));
});
afterAll(() => {
  providePainterWorkers(null);
});

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "atlas-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "atlas-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

test("Atlas declares its commands, an empty title list and the old toolbar as default", () => {
  const view = buildAtlasView(recordingWindow());
  const win = view.root;
  const spec: Array<[string, string, string]> = [
    ["atlas.mode-pan", "Pan & Zoom", "globe"],
    ["atlas.mode-pin", "Drop Pushpin", "flag"],
    ["atlas.mode-route", "Plan Route", "target"],
    ["atlas.zoom-in", "Zoom In", "plus"],
    ["atlas.zoom-out", "Zoom Out", "minus"],
    ["atlas.clear", "Clear Pins & Route", "trash"],
    ["atlas.layers", "Map Layers", "database"],
  ];
  for (const [id, label, icon] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Atlas declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon()]).toEqual([label, icon]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "atlas.mode-pan",
    "atlas.mode-pin",
    "atlas.mode-route",
    "atlas.zoom-in",
    "atlas.zoom-out",
    "atlas.clear",
    "atlas.layers",
    "flexible-space",
    "atlas.search",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["atlas.search"]);
  view.onQuit();
});

test("the mode commands are toggles that follow and set the map's mode", () => {
  const view = buildAtlasView(recordingWindow());
  const win = view.root;
  const [pan, pin, route] = ["pan", "pin", "route"].map((m) =>
    requiredFixtureValue(
      win.command(`atlas.mode-${m}`),
      "the mode commands are toggles that follow and set the map's mode requires win.command(`atlas.mode-${m}`)",
    ),
  );
  expect([pan.isChecked(), pin.isChecked(), route.isChecked()]).toEqual([true, false, false]);
  pin.run();
  expect([pan.isChecked(), pin.isChecked(), route.isChecked()]).toEqual([false, true, false]);
  route.run();
  expect([pan.isChecked(), pin.isChecked(), route.isChecked()]).toEqual([false, false, true]);
  view.onQuit();
});

test("Map Layers is a submenu whose Roads radios and Overlays checks fill as it opens", async () => {
  const view = buildAtlasView(recordingWindow());
  const layers = requiredFixtureValue(
    view.root.command("atlas.layers"),
    'Map Layers is a submenu whose Roads radios and Overlays checks fill as it opens requires view.root.command("atlas.layers")',
  );
  const menu = requiredFixtureValue(
    layers.getSubmenu(),
    "Map Layers is a submenu whose Roads radios and Overlays checks fill as it opens requires layers.getSubmenu()",
  );
  expect(menu.items()).toHaveLength(0);
  await sourceRows(menu);
  const rows = menu.items();
  expect(rows[0].getText()).toBe("Roads");
  // One road source is the active radio; overlays are checks.
  expect(rows.filter((r) => r.getIndicator() === "radio" && r.isChecked())).toHaveLength(1);
  expect(rows.some((r) => r.getIndicator() === "check")).toBe(true);
  view.onQuit();
});

function press(
  renderer: RecordingRenderer,
  id: number,
  key: string,
  shift = false,
  inText = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    key,
    code: key,
    modifiers: { shift, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
}

test("+ (or =) and - zoom the map; typed into the search field they stay text", () => {
  const renderer = new RecordingRenderer();
  const view = buildAtlasView(recordingWindow(renderer));
  const win = view.root;
  expect(
    requiredFixtureValue(
      win.command("atlas.zoom-in"),
      '+ (or =) and - zoom the map; typed into the search field they stay text requires win.command("atlas.zoom-in")',
    ).getShortcuts(),
  ).toEqual(["+", "="]);
  expect(
    requiredFixtureValue(
      win.command("atlas.zoom-out"),
      '+ (or =) and - zoom the map; typed into the search field they stay text requires win.command("atlas.zoom-out")',
    ).getShortcuts(),
  ).toEqual(["-"]);
  const calls: string[] = [];
  for (const id of ["atlas.zoom-in", "atlas.zoom-out"]) {
    requiredFixtureValue(
      win.command(id),
      "+ (or =) and - zoom the map; typed into the search field they stay text requires win.command(id)",
    ).run = () => {
      calls.push(id);
      return true;
    };
  }
  press(renderer, win.id, "+", true);
  press(renderer, win.id, "=");
  press(renderer, win.id, "-");
  expect(calls).toEqual(["atlas.zoom-in", "atlas.zoom-in", "atlas.zoom-out"]);
  calls.length = 0;
  press(renderer, win.id, "-", false, true);
  expect(calls).toEqual([]);
  // No other command in the window shares a chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  view.onQuit();
});
