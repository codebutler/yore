import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { providePainterWorkers } from "../../sdk/gui/internal/painter-workers.ts";
import { buildAtlasView } from "./view.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import type { WorkerLike } from "./route-client.ts";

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

/** A routing worker that never answers (the Find index never arrives). */
const silentWorker = (): WorkerLike => ({
  postMessage() {},
  terminate() {},
  set onmessage(_fn: ((e: { data: unknown }) => void) | null) {},
  set onerror(_fn: ((e: unknown) => void) | null) {},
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

function build(renderer?: RecordingRenderer) {
  return buildAtlasView(recordingWindow(renderer), { spawnRouteWorker: silentWorker });
}

test("the toolbar holds exactly Zoom In, Zoom Out and Fit Route; the title list is empty", () => {
  const view = build();
  const win = view.root;
  const spec: Array<[string, string, string]> = [
    ["atlas.zoom-in", "Zoom In", "plus"],
    ["atlas.zoom-out", "Zoom Out", "minus"],
    ["atlas.fit-route", "Fit Route", "target"],
    ["atlas.find", "Find…", "search"],
  ];
  for (const [id, label, icon] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Atlas declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon()]).toEqual([label, icon]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual(["atlas.zoom-in", "atlas.zoom-out", "atlas.fit-route"]);
  expect(win.toolbarItems()).toEqual([]);
  view.onQuit();
});

test("there are no mode commands, no search item and no layers menu", () => {
  const view = build();
  const ids = view.root.commands().map((c) => c.id);
  expect(ids.filter((id) => id.startsWith("atlas.mode-"))).toEqual([]);
  for (const gone of ["atlas.search", "atlas.layers", "atlas.clear"])
    expect(ids).not.toContain(gone);
  view.onQuit();
});

test("Fit Route is disabled until there is a route", () => {
  const view = build();
  const fit = requiredFixtureValue(
    view.root.command("atlas.fit-route"),
    "Fit Route is disabled until there is a route requires the Fit Route command",
  );
  expect(fit.isEnabled()).toBe(false);
  const itinerary = {
    passes: [],
    meters: 1,
    seconds: 1,
    days: 0,
    states: [],
    gallons: 0,
    fuelCost: 0,
  };
  // A plan whose first leg failed has no route to fit.
  view.context.plan.set({
    itinerary: { ...itinerary, steps: [] },
    failedLeg: 0,
    editionUsed: "base",
  });
  expect(fit.isEnabled()).toBe(false);
  const step = {
    kind: "depart" as const,
    heading: "E" as const,
    legMeters: 1,
    totalMeters: 1,
    clock: 0,
    path: [
      [-105, 41],
      [-104, 41],
    ] as [number, number][],
  };
  view.context.plan.set({ itinerary: { ...itinerary, steps: [step] }, editionUsed: "base" });
  expect(fit.isEnabled()).toBe(true);
  view.context.plan.set(null);
  expect(fit.isEnabled()).toBe(false);
  view.onQuit();
});

test("Find is ⌘F and shows the Find panel in front, asking it for the caret", () => {
  const view = build();
  const find = requiredFixtureValue(
    view.root.command("atlas.find"),
    "Find requires the Find command",
  );
  expect(find.getShortcuts()).toEqual(["mod+f"]);
  const dock = view.context.dock;
  // Directions is the group's active tab by default.
  dock.close("find");
  expect(dock.isPanelVisible("find")).toBe(false);
  const asked = view.context.findRequested.get();
  find.run();
  expect(dock.isPanelVisible("find")).toBe(true);
  expect(view.context.findRequested.get()).toBe(asked + 1);
  view.onQuit();
});

test("the dock declares every panel; Itinerary and Overview start closed", () => {
  const view = build();
  const dock = view.context.dock;
  for (const id of ["find", "directions", "pins", "layers"])
    expect([id, dock.isPanelVisible(id)]).toEqual([id, true]);
  for (const id of ["itinerary", "overview"])
    expect([id, dock.isPanelVisible(id)]).toEqual([id, false]);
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

test("+ (or =) and - zoom the map; typed into a field they stay text", () => {
  const renderer = new RecordingRenderer();
  const view = build(renderer);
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

test("the perf dump global is set with its flag and goes on quit", () => {
  const g = globalThis as typeof globalThis & { yoreAtlasPerf?: unknown };
  const release = bindTestStorage(new Map([["yore.atlas.perfDebug", "1"]]));
  try {
    const view = build();
    expect(g.yoreAtlasPerf).toBeDefined();
    view.onQuit();
    expect(g.yoreAtlasPerf).toBeUndefined();
  } finally {
    release();
  }
});
