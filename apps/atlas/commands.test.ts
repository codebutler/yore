import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { providePainterWorkers } from "../../sdk/gui/internal/painter-workers.ts";
import { buildAtlasView } from "./view.ts";
import { createDiscStatuses } from "./disc-status.ts";
import { signal } from "../../sdk/std/signal.ts";
import { bookletContent, printTrip } from "./print.ts";
import { MI } from "./ribbon.ts";
import type { RibbonFrame } from "./ribbon-worker.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import type { WorkerLike } from "./route-client.ts";

// The map draws in a painter worker the desktop starts; a headless view gets a
// worker that never paints, which is all the commands need.
// App state reads need storage; a test realm binds none of its own.
const local = new Map<string, string>();
let releaseStorage = () => {};
const postedFrames: unknown[] = [];
beforeAll(() => {
  releaseStorage = bindTestStorage(local);
  providePainterWorkers(() => ({
    thread: {} as never,
    post(m: unknown) {
      postedFrames.push(m);
    },
    onMessage: () => () => {},
    onError: () => () => {},
    terminate() {},
  }));
});
afterAll(() => {
  releaseStorage();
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
  return buildAtlasView(recordingWindow(renderer), {
    spawnRouteWorker: silentWorker,
    discs: createDiscStatuses({ ids: [], list: () => Promise.resolve([]) }),
  });
}

test("the toolbar holds exactly Zoom In, Zoom Out and Fit Route; Print Trip… leads the title list", () => {
  const view = build();
  const win = view.root;
  const spec: Array<[string, string, string]> = [
    ["atlas.zoom-in", "Zoom In", "plus"],
    ["atlas.zoom-out", "Zoom Out", "minus"],
    ["atlas.fit-route", "Fit Route", "target"],
    ["atlas.find", "Find…", "search"],
    ["atlas.print", "Print Trip…", "printer"],
    ["atlas.add-to-calendar", "Add to Calendar…", "calendar"],
    ["atlas.mail-directions", "Mail Directions…", "mail"],
  ];
  for (const [id, label, icon] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Atlas declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon()]).toEqual([label, icon]);
  }
  expect(win.getTitleCommands()).toEqual([
    "atlas.print",
    "atlas.add-to-calendar",
    "atlas.mail-directions",
    "separator",
    "atlas.play-years",
    "separator",
    "document.share",
  ]);
  for (const id of ["atlas.print", "atlas.add-to-calendar", "atlas.mail-directions"])
    expect(requiredFixtureValue(win.command(id), "win.command(id)").getGroup()).toBe("Trip");
  expect(
    requiredFixtureValue(win.command("atlas.print"), 'win.command("atlas.print")').getShortcuts(),
  ).toEqual(["mod+p"]);
  expect(win.toolbarEntries()).toEqual(["atlas.zoom-in", "atlas.zoom-out", "atlas.fit-route"]);
  expect(win.toolbarItems()).toEqual([]);
  view.onQuit();
});

test("Play Years is a Map command, in the title list, off until it can play", async () => {
  const view = build();
  try {
    const play = requiredFixtureValue(view.root.command("atlas.play-years"), "Play Years");
    expect([play.getLabel(), play.getIcon(), play.getGroup()]).toEqual([
      "Play Years",
      "play",
      "Map",
    ]);
    // No directions yet (and a fresh desktop's map is Built-in): it says why.
    expect(play.isEnabled()).toBe(false);
    expect(view.context.playBlocked.get()).not.toBeNull();
    view.context.mapChoice.set({ map: "base", year: 1999 });
    expect(view.context.playBlocked.get()).toBe("Choose a year's map first");
    view.context.mapChoice.set({ map: "year", year: 1850 });
    expect(view.context.playBlocked.get()).toBe("Install History in Layers first");
  } finally {
    view.onQuit();
  }

  const statuses = createDiscStatuses({
    ids: ["atlas-history"],
    list: () =>
      Promise.resolve([
        {
          id: "atlas-history",
          state: "current",
          bytes: 10,
          unavailableReason: null,
          published: true,
        },
      ]),
  });
  await statuses.loaded;
  const withHistory = buildAtlasView(recordingWindow(), {
    spawnRouteWorker: silentWorker,
    discs: statuses,
  });
  try {
    withHistory.context.mapChoice.set({ map: "year", year: 1850 });
    expect(withHistory.context.playBlocked.get()).toBeNull();
    expect(
      requiredFixtureValue(withHistory.root.command("atlas.play-years"), "Play Years").isEnabled(),
    ).toBe(true);
    withHistory.context.play.start();
    expect(withHistory.context.play.playing.get()).toBe(true);
    expect(withHistory.context.play.year.get()).toBe(1860);
    withHistory.context.play.stop("button");
    expect(withHistory.context.play.playing.get()).toBe(false);
  } finally {
    withHistory.onQuit();
  }
});

test("there are no mode commands, no search item and no layers menu", () => {
  const view = build();
  const ids = view.root.commands().map((c) => c.id);
  expect(ids.filter((id) => id.startsWith("atlas.mode-"))).toEqual([]);
  for (const gone of ["atlas.search", "atlas.layers", "atlas.clear"])
    expect(ids).not.toContain(gone);
  view.onQuit();
});

test("Fit Route and the Trip commands are disabled until there is a route", () => {
  const view = build();
  const fit = requiredFixtureValue(
    view.root.command("atlas.fit-route"),
    "Fit Route is disabled until there is a route requires the Fit Route command",
  );
  // Print Trip… follows the same rule: a plan with steps.
  const print = requiredFixtureValue(view.root.command("atlas.print"), "the Print Trip command");
  const calendar = requiredFixtureValue(
    view.root.command("atlas.add-to-calendar"),
    "the Add to Calendar command",
  );
  const mail = requiredFixtureValue(
    view.root.command("atlas.mail-directions"),
    "the Mail Directions command",
  );
  expect(fit.isEnabled()).toBe(false);
  expect([calendar.isEnabled(), mail.isEnabled()]).toEqual([false, false]);
  expect(print.isEnabled()).toBe(false);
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
  expect(print.isEnabled()).toBe(true);
  // Add to Calendar… and Mail Directions… also need the trip's link: two
  // resolved stops (a letter never carries an empty link).
  expect([calendar.isEnabled(), mail.isEnabled()]).toEqual([false, false]);
  const at = (id: string, lon: number, label: string) => ({
    id,
    source: { kind: "point" as const, lon, lat: 41, label },
    resolved: { lon, lat: 41, label },
    resolvedOn: "base",
  });
  view.context.stops.load([at("a", -105, "Here"), at("b", -104, "There")], false);
  expect([calendar.isEnabled(), mail.isEnabled()]).toEqual([true, true]);
  view.context.plan.set(null);
  expect(fit.isEnabled()).toBe(false);
  expect(print.isEnabled()).toBe(false);
  expect([calendar.isEnabled(), mail.isEnabled()]).toEqual([false, false]);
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
  local.set("yore.atlas.perfDebug", "1");
  try {
    const view = build();
    expect(g.yoreAtlasPerf).toBeDefined();
    view.onQuit();
    expect(g.yoreAtlasPerf).toBeUndefined();
  } finally {
    local.delete("yore.atlas.perfDebug");
  }
});

test("the booklet is page 1 and one strip page per 16 steps, each after a page break", async () => {
  const view = build();
  try {
    expect(bookletContent(view.context, "Trip")).toBeNull();
    const regional = { ...view.context, regionalView: signal(true) };
    const map = requiredFixtureValue(bookletContent(regional, "Amsterdam"), "regional print page");
    expect(map.childNodes).toHaveLength(2); // title and map, with no route to describe
    const steps = Array.from({ length: 40 }, (_, i) => ({
      kind: i === 0 ? ("depart" as const) : i === 39 ? ("arrive" as const) : ("continue" as const),
      heading: "E" as const,
      legMeters: i === 39 ? 0 : MI,
      totalMeters: i * MI,
      clock: 0,
      near: i === 0 ? "Alpha" : i === 39 ? "Beta" : undefined,
      road: i === 39 ? undefined : { kind: "I" as const, number: "80", name: "80" },
      path: [[-120 + i * 0.01, 39]] as [number, number][],
    }));
    view.context.plan.set({
      itinerary: {
        steps,
        passes: [],
        meters: 39 * MI,
        seconds: 3600,
        days: 1,
        states: ["Nevada"],
        gallons: 1,
        fuelCost: 4,
      },
      editionUsed: "base",
    });
    postedFrames.length = 0;
    const content = requiredFixtureValue(
      bookletContent(view.context, "Reno Run"),
      'bookletContent(view.context, "Reno Run")',
    );
    const pages = content.childNodes;
    expect(pages.length).toBe(1 + 3);
    const noProfRibbons = postedFrames.filter(
      (m): m is RibbonFrame =>
        typeof m === "object" && m !== null && "items" in m && (m as RibbonFrame).paper === true,
    );
    expect(noProfRibbons).toHaveLength(3);
    expect(noProfRibbons.every((f) => f.profile === undefined)).toBe(true);

    postedFrames.length = 0;
    const prof = {
      samples: [
        [0, 1200] as [number, number],
        [20, 1800] as [number, number],
        [39, 1400] as [number, number],
      ],
      labels: [{ miles: 20, name: "Donner Pass", ft: 7056, kind: "pass" as const }],
      low: 1200,
      high: 1800,
    };
    let printedTitle = "";
    const withPlaces = {
      ...view.context,
      window: {
        printContent(_w: unknown, opts: { title?: string }) {
          printedTitle = opts.title ?? "";
        },
      } as unknown as typeof view.context.window,
      places: signal({
        search: () => Promise.resolve([]),
        inBox: () => Promise.resolve([]),
        describe: () => Promise.resolve(null),
        profile: () => Promise.resolve(prof),
        dispose: () => {},
      }),
    };
    await printTrip(withPlaces, "Reno Run");
    expect(printedTitle).toBe("Reno Run");
    const profRibbons = postedFrames.filter(
      (m): m is RibbonFrame =>
        typeof m === "object" && m !== null && "items" in m && (m as RibbonFrame).paper === true,
    );
    expect(profRibbons).toHaveLength(3);
    for (const f of profRibbons) {
      expect(f.profile?.low).toBe(1200);
      expect(f.profile?.high).toBe(1800);
      expect(f.profile?.points.length).toBeGreaterThanOrEqual(2);
    }
    expect(
      profRibbons.some((f) => f.items.some((i) => i.kind === "pass" && i.label.includes("Donner"))),
    ).toBe(true);
  } finally {
    view.onQuit();
  }
});
