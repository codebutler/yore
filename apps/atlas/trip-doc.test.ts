import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { signal } from "../../sdk/std/signal.ts";
import { createStops } from "./stops.ts";
import {
  bindTrip,
  editionNoteText,
  legacyItems,
  TRIP_KIND,
  withLegacyItems,
  type TripDoc,
  type TripModels,
} from "./trip-doc.ts";
import type { AddressAnswer } from "./address-answer.ts";
import {
  encodeTrip,
  emptyTrip,
  MAX_PINS,
  MAX_STRING,
  MAX_VIEWS,
  type Annotation,
  type Measure,
  type Trip,
  type TripPin,
} from "./trip-file.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import { choiceFromEdition } from "./map-choice.ts";
import { editionById } from "./editions.ts";
import type { RouteOptions } from "./router.ts";
import { createViews } from "./views.ts";
import { openDocumentFile } from "../../sdk/lib/documents/internal/value-document.ts";
import type { ViewPlace } from "./views.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

/** The map choice an edition id stands for. */
const on = (edition: string) => choiceFromEdition(edition, 2006);

const settle = () => new Promise((r) => setTimeout(r, 0));

function fakeDoc(value: JsonValue, editable = true) {
  const changes: ((e: { local: boolean }) => void)[] = [];
  const shares: (() => void)[] = [];
  const sets: { value: JsonValue; label: string }[] = [];
  const doc = {
    value,
    editable,
    set(v: JsonValue, label: string) {
      sets.push({ value: v, label });
      doc.value = v;
      for (const fn of changes) fn({ local: true });
    },
    onChange: (fn: (e: { local: boolean }) => void) => void changes.push(fn),
    onShareChange: (fn: () => void) => void shares.push(fn),
    /** A value from elsewhere: Undo, Revert, a peer. */
    remote(v: JsonValue) {
      doc.value = v;
      for (const fn of changes) fn({ local: false });
    },
    share(on: boolean) {
      doc.editable = on;
      for (const fn of shares) fn();
    },
  };
  return { doc: doc as TripDoc & typeof doc, sets };
}

function fakeModels(
  start = "base",
  lookups = { count: 0 },
  lookupAddress?: (q: string, lane: string) => Promise<AddressAnswer | null>,
) {
  let n = 0;
  const stops = createStops({
    ...(lookupAddress ? { lookupAddress } : {}),
    lookup: (q) => {
      lookups.count++;
      return q.toLowerCase().startsWith("hart")
        ? [{ id: "h", label: "Hartford, CT", detail: "", lon: -72.7, lat: 41.8 }]
        : [];
    },
    newId: () => `stop-new-${String(++n)}`,
  });
  const views = createViews({ newId: () => `view-new-${String(++n)}` });
  const pinFns: ((p: TripPin[], l: string) => void)[] = [];
  const measureFns: ((m: Measure[], l: string) => void)[] = [];
  const noteFns: ((a: Annotation[], l: string) => void)[] = [];
  const edition = signal(start);
  const calls = {
    shown: [] as string[],
    editable: [] as boolean[],
    restored: [] as ViewPlace[],
    pins: [] as TripPin[],
    measures: [] as Measure[],
    annotations: [] as Annotation[],
    annotationSets: 0,
  };
  const engine = {
    setPins: (p: readonly TripPin[]) => void (calls.pins = p.slice()),
    onPinsEdit: (fn: (p: TripPin[], l: string) => void) => {
      pinFns.push(fn);
      return () => {};
    },
    setAnnotations: (a: readonly Annotation[]) => {
      calls.annotations = a.slice();
      calls.annotationSets++;
    },
    onAnnotationsEdit: (fn: (a: Annotation[], l: string) => void) => {
      noteFns.push(fn);
      return () => {};
    },
    setMeasures: (m: readonly Measure[]) => void (calls.measures = m.slice()),
    onMeasuresEdit: (fn: (m: Measure[], l: string) => void) => {
      measureFns.push(fn);
      return () => {};
    },
    currentView: (): ViewPlace => ({ cx: 1, cy: 2, scale: 3 }),
    restoreView: (v: ViewPlace) => void calls.restored.push(v),
    setEditable: (on: boolean) => void calls.editable.push(on),
    showEdition: (id: string) => {
      calls.shown.push(id);
      return Promise.resolve(true);
    },
  };
  const models: TripModels = {
    stops,
    views,
    engine,
    options: signal<RouteOptions>({
      objective: "quickest",
      avoidTolls: false,
      avoidFerries: false,
    }),
    settings: signal({ ...DEFAULT_TRIP }),
    edition,
    mapChoice: signal(on(start)),
  };
  return {
    models,
    calls,
    dropPin(pins: TripPin[]) {
      calls.pins = pins;
      for (const fn of pinFns) fn(pins, "Drop Pushpin");
    },
    measure(measures: Measure[]) {
      calls.measures = measures;
      for (const fn of measureFns) fn(measures, "Measure 1.0 mi");
    },
    annotate(annotations: Annotation[], label: string) {
      calls.annotations = annotations;
      for (const fn of noteFns) fn(annotations, label);
    },
  };
}

const env = (
  installed: string[] = ["base"],
  publishedForWrite: (e: string) => boolean = ALL,
  published: (e: string) => boolean = ALL,
) => ({
  installed: (e: string) => installed.includes(e),
  published,
  publishedForWrite,
  defaults: () => ({ settings: { ...DEFAULT_TRIP }, map: on("base") }),
});

function tripValue(patch: Partial<Trip> = {}): JsonValue {
  const t = emptyTrip(DEFAULT_TRIP, on("base"));
  t.stops = [
    {
      id: "a",
      source: { kind: "point", lon: -87.6, lat: 41.9, label: "Chicago" },
      resolved: { lon: -87.6, lat: 41.9, label: "Chicago" },
      resolvedOn: "base",
    },
    {
      id: "b",
      source: { kind: "point", lon: -105, lat: 39.7, label: "Denver" },
      resolved: { lon: -105, lat: 39.7, label: "Denver" },
      resolvedOn: "base",
    },
  ];
  t.view = { cx: 10, cy: 20, scale: 30 };
  return encodeTrip({ ...t, ...patch }, ALL);
}

const asKeys = (v: JsonValue) => v as Record<string, JsonValue>;
/** The keys whose values differ between two trip values. */
const keyDiff = (a: JsonValue, b: JsonValue) => {
  const ao = asKeys(a);
  const bo = asKeys(b);
  return [...new Set([...Object.keys(ao), ...Object.keys(bo)])]
    .filter((k) => JSON.stringify(ao[k]) !== JSON.stringify(bo[k]))
    .sort();
};

const pin = (id: string, n: number): TripPin => ({ id, lon: -90, lat: 40, label: id, n });
const line = (id: string, n: number): Annotation => ({
  id,
  kind: "line",
  points: [
    [-90, 40],
    [-89, 41],
  ],
  n,
});
const measure = (id: string, n: number): Measure => ({
  id,
  kind: "radius",
  centre: [-90, 40],
  miles: 10,
  n,
});

describe("bindTrip", () => {
  test("opening applies the trip and writes nothing", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    expect(f.models.stops.stops.get().map((s) => s.id)).toEqual(["a", "b"]);
    expect(f.calls.restored).toEqual([{ cx: 10, cy: 20, scale: 30 }]);
    expect(sets.length).toBe(0);
  });

  test("a 1992 trip on a desktop without the 1992 disc shows no roads, unedited", async () => {
    const { doc, sets } = fakeDoc(
      tripValue({
        map: on("atlas-1992"),
        stops: [
          {
            id: "a",
            source: { kind: "place", query: "Hartford" },
            resolved: { lon: -72.7, lat: 41.8, label: "Hartford, CT" },
            resolvedOn: "atlas-1992",
          },
          {
            id: "b",
            source: { kind: "point", lon: -105, lat: 39.7, label: "Denver" },
            resolved: { lon: -105, lat: 39.7, label: "Denver" },
            resolvedOn: "atlas-1992",
          },
        ],
      }),
    );
    const f = fakeModels("atlas-2000");
    // Supersedes the Trips plan's fallback: never the built-in highways or the
    // user's edition under a year (ruling 1, amended); a newer disc is no stand-in.
    const binding = bindTrip(doc, f.models, env(["base", "atlas-2006"]));
    await settle();
    expect(f.calls.shown).toEqual(["none"]);
    expect(f.models.edition.get()).toBe("none");
    expect(binding.editionNote.get()).toBe(
      "Planned on the 1992 map — that disc is not installed here.",
    );
    expect(f.models.mapChoice.get()).toEqual({ map: "year", year: 1992 });
    expect(sets.length).toBe(0);
    // A later edit keeps the trip's own edition.
    f.models.stops.add();
    expect(sets.length).toBe(1);
    expect((requiredFixtureValue(sets[0], "sets[0]").value as { edition: string }).edition).toBe(
      "atlas-1992",
    );
  });

  test("a place saved before its lookup settled is looked up on open, writing nothing", async () => {
    const { doc, sets } = fakeDoc(
      tripValue({
        stops: [
          {
            id: "a",
            source: { kind: "place", query: "Hartford" },
            resolved: null,
            resolvedOn: null,
          },
          {
            id: "b",
            source: { kind: "point", lon: -105, lat: 39.7, label: "Denver" },
            resolved: { lon: -105, lat: 39.7, label: "Denver" },
            resolvedOn: "base",
          },
        ],
      }),
    );
    const lookups = { count: 0 };
    const f = fakeModels("base", lookups);
    bindTrip(doc, f.models, env());
    await settle();
    expect(lookups.count).toBeGreaterThan(0);
    expect(sets.length).toBe(0);
  });

  test("one user edit is one labelled set", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.models.stops.add();
    expect(sets.map((s) => s.label)).toEqual(["Add Stop"]);
    const value = requiredFixtureValue(sets[0], "sets[0]").value as {
      stops: unknown[];
      view: unknown;
    };
    expect(value.stops.length).toBe(3);
    expect(value.view).toEqual({ cx: 1, cy: 2, scale: 3 });
  });

  test("edited writes options and settings as one step", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env());
    await settle();
    f.models.options.set({ objective: "shortest", avoidTolls: true, avoidFerries: false });
    binding.edited("Route Options", "options");
    expect(sets.map((s) => s.label)).toEqual(["Route Options"]);
    expect(
      (requiredFixtureValue(sets[0], "sets[0]").value as { options: RouteOptions }).options
        .objective,
    ).toBe("shortest");
  });

  test("a link's route is one Route from Link edit that touches only stops", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: on("base") }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env());
    await settle();
    f.models.options.set({ objective: "shortest", avoidTolls: true, avoidFerries: false });
    const ok = binding.seedRoute([
      { kind: "place", query: "Hartford" },
      { kind: "point", lon: -105, lat: 39.7, label: "39.7, -105" },
    ]);
    await settle();
    expect(ok).toBe(true);
    expect(sets.map((s) => s.label)).toEqual(["Route from Link"]);
    const written = requiredFixtureValue(sets[0], "sets[0]").value as {
      stops: { id: string }[];
      options?: unknown;
    };
    expect(written.stops.map((s) => s.id)).toEqual(["stop-1", "stop-2"]);
    // Options were not this edit's: the value still has the file's own.
    expect(written.options).toEqual((tripValue() as { options?: unknown }).options);
    expect(
      requiredFixtureValue(f.models.stops.stops.get()[0], "f.models.stops.stops.get()[0]").resolved
        ?.label,
    ).toBe("Hartford, CT");
    expect(sets.length).toBe(1);
  });

  test("a read-only trip refuses a link's route", async () => {
    const { doc, sets } = fakeDoc(tripValue(), false);
    const binding = bindTrip(doc, fakeModels().models, env());
    await settle();
    expect(binding.seedRoute([{ kind: "place", query: "A" }])).toBe(false);
    expect(sets.length).toBe(0);
  });

  test("remote or undo values apply without writing back", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    const t = emptyTrip(DEFAULT_TRIP, on("base"));
    t.stops = [
      ...t.stops,
      {
        id: "c",
        source: { kind: "point", lon: 1, lat: 2, label: "X" },
        resolved: { lon: 1, lat: 2, label: "X" },
        resolvedOn: "base",
      },
    ];
    t.pins = [pin("p1", 1)];
    doc.remote(encodeTrip(t, ALL));
    await settle();
    expect(f.models.stops.stops.get().map((s) => s.id)).toEqual(["s1", "s2", "c"]);
    expect(f.calls.pins.map((p) => p.id)).toEqual(["p1"]);
    expect(sets.length).toBe(0);
  });

  test("remote view is ignored after open", async () => {
    const { doc } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    doc.remote(tripValue({ view: { cx: 99, cy: 99, scale: 99 } }));
    await settle();
    expect(f.calls.restored).toEqual([{ cx: 10, cy: 20, scale: 30 }]);
  });

  test("undo across kinds", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    const v0 = doc.value;
    f.models.stops.add();
    const v1 = doc.value;
    f.dropPin([pin("p1", 1)]);
    const v2 = doc.value;
    f.measure([measure("m1", 1)]);
    expect(sets.length).toBe(3);

    doc.remote(v2); // Undo the measurement
    expect(f.calls.measures).toEqual([]);
    expect(f.calls.pins.map((p) => p.id)).toEqual(["p1"]);
    expect(f.models.stops.stops.get().length).toBe(3);
    doc.remote(v1); // Undo the pin
    expect(f.calls.pins).toEqual([]);
    expect(f.models.stops.stops.get().length).toBe(3);
    doc.remote(v0); // Undo the stop
    expect(f.models.stops.stops.get().length).toBe(2);
    await settle();
    expect(sets.length).toBe(3);
  });

  test("a plan result never writes", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    // A plan lands: the view's effects set the plan and selection, neither of
    // them a model the binding writes from; re-resolving writes nothing either.
    f.models.stops.reresolve("base");
    f.models.stops.indexLanded("base");
    await settle();
    expect(sets.length).toBe(0);
  });

  test("not editable disables engine edits", async () => {
    const { doc, sets } = fakeDoc(tripValue(), false);
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env());
    await settle();
    expect(f.calls.editable).toEqual([false]);
    expect(binding.editable.get()).toBe(false);
    f.models.stops.add();
    expect(sets.length).toBe(0);
    doc.share(true);
    expect(f.calls.editable).toEqual([false, true]);
    expect(binding.editable.get()).toBe(true);
  });

  test("a user's map pick becomes the trip's, all four map keys in one edit", async () => {
    const opened = tripValue();
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-data"]));
    await settle();
    f.models.edition.set("atlas-data");
    f.models.mapChoice.set(on("atlas-data"));
    binding.edited("Map", "map");
    expect(sets.length).toBe(1);
    const set = requiredFixtureValue(sets[0], "sets[0]");
    expect(set.label).toBe("Map");
    expect(set.value).toMatchObject({
      map: "detailed",
      year: 2006,
      edition: "atlas-data",
      mapEdition: "atlas-data",
    });
    expect(keyDiff(opened, set.value)).toEqual(["edition", "map", "mapEdition", "view"]);
    expect(binding.editionNote.get()).toBeNull();
  });

  test("a year with an older edition on the map writes the year's edition, noted", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"]));
    await settle();
    f.models.edition.set("atlas-1992");
    f.models.mapChoice.set({ map: "year", year: 2001 });
    binding.edited("Year", "map");
    expect(requiredFixtureValue(sets[0], "sets[0]").value).toMatchObject({
      map: "year",
      year: 2001,
      edition: "atlas-2001",
      mapEdition: "atlas-2001",
    });
    expect(binding.editionNote.get()).toBe("Planned on the 2001 map — shown on the 1992 map.");
  });

  test("an unpublished edition is never written as the trip's edition", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    // Nothing after 2000 is published (the phase 1 rows before their discs are).
    const upTo2000 = (e: string): boolean => (editionById(e)?.year ?? 0) <= 2000;
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"], upTo2000, upTo2000));
    await settle();
    f.models.edition.set("atlas-1992");
    f.models.mapChoice.set({ map: "year", year: 2010 });
    binding.edited("Year", "map");
    expect(requiredFixtureValue(sets[0], "sets[0]").value).toMatchObject({
      map: "year",
      year: 2010,
      edition: "atlas-2000",
      mapEdition: "atlas-2000",
    });
    expect(binding.editionNote.get()).toBe("Planned on the 2000 map — shown on the 1992 map.");
  });

  test("after a failed catalog read the trip still shows its installed roads; writes record base", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: { map: "year", year: 2000 } }));
    const f = fakeModels();
    // The read failed: display counts the unknown as published, writes do not.
    const binding = bindTrip(
      doc,
      f.models,
      env(["base", "atlas-2000"], () => false, ALL),
    );
    await settle();
    expect(f.calls.shown).toEqual(["atlas-2000"]);
    expect(binding.editionNote.get()).toBeNull();
    f.models.edition.set("atlas-2000");
    f.models.mapChoice.set({ map: "year", year: 2004 });
    binding.edited("Year", "map");
    expect(requiredFixtureValue(sets[0], "sets[0]").value).toMatchObject({
      map: "year",
      year: 2004,
      edition: "base",
      mapEdition: "base",
    });
  });

  test("before the catalog is read, writes fail closed (no disc edition published)", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    const binding = bindTrip(
      doc,
      f.models,
      env(["base"], () => false),
    );
    await settle();
    f.models.mapChoice.set({ map: "year", year: 2001 });
    binding.edited("Year", "map");
    expect(requiredFixtureValue(sets[0], "sets[0]").value).toMatchObject({
      map: "year",
      year: 2001,
      edition: "base",
      mapEdition: "base",
    });
  });

  test("an older Atlas's remote write of only edition moves the shown map", async () => {
    const opened = tripValue({ map: on("atlas-2006") });
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992", "atlas-2006"]));
    await settle();
    expect(f.calls.shown).toEqual(["atlas-2006"]);
    // An older Atlas rewrites `edition` and leaves map, year and mapEdition.
    doc.remote({ ...asKeys(opened), edition: "atlas-1992" });
    await settle();
    expect(f.calls.shown).toEqual(["atlas-2006", "atlas-1992"]);
    expect(f.models.edition.get()).toBe("atlas-1992");
    expect(f.models.mapChoice.get()).toEqual({ map: "year", year: 1992 });
    expect(binding.editionNote.get()).toBeNull();
    expect(sets.length).toBe(0);
    // An unrelated edit writes only its own keys: the four keys are left as found.
    f.dropPin([pin("p1", 1)]);
    expect(requiredFixtureValue(sets[0], "sets[0]").value).toMatchObject({
      year: 2006,
      edition: "atlas-1992",
      mapEdition: "atlas-2006",
    });
    // A map edit makes all four agree.
    f.models.mapChoice.set({ map: "year", year: 1993 });
    binding.edited("Year", "map");
    expect(requiredFixtureValue(sets[1], "sets[1]").value).toMatchObject({
      map: "year",
      year: 1993,
      edition: "atlas-1992",
      mapEdition: "atlas-1992",
    });
  });

  test("changing regions leaves the new trip camera to its regional fit", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-georgia-2008"]));
    await settle();
    f.models.mapChoice.set({ map: "year", year: 2008, region: "georgia" });
    binding.edited("Georgia", "map");
    expect(sets[0]?.value).toMatchObject({ region: "georgia", view: null });
  });

  test("opening a European trip without its disc still puts the European base under it", async () => {
    const map = { map: "year" as const, year: 2005, region: "europe" as const };
    const { doc } = fakeDoc(tripValue({ map }));
    const f = fakeModels();
    const shown: [string, string | undefined][] = [];
    f.models.engine.showEdition = (id, region) => {
      shown.push([id, region]);
      return Promise.resolve(true);
    };
    bindTrip(doc, f.models, env(["base", "atlas-2005"]));
    await settle();
    expect(shown).toEqual([["none", "europe"]]);
    expect(f.models.mapChoice.get()).toEqual(map);
  });

  test("installing the trip's own missing disc clears the note and writes nothing", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: on("atlas-1992") }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base"]));
    await settle();
    expect(binding.editionNote.get()).toBe(
      "Planned on the 1992 map — that disc is not installed here.",
    );
    // Layers installs 1992 and shows it; the choice is unchanged.
    f.models.edition.set("atlas-1992");
    binding.mapShown();
    expect(binding.editionNote.get()).toBeNull();
    expect(f.models.mapChoice.get()).toEqual({ map: "year", year: 1992 });
    expect(sets.length).toBe(0);
  });

  test("a 2006 trip on a desktop with only the 1992 disc shows 1992 with the note, unedited", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: on("atlas-2006") }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"]));
    await settle();
    expect(f.calls.shown).toEqual(["atlas-1992"]);
    expect(f.models.edition.get()).toBe("atlas-1992");
    expect(binding.editionNote.get()).toBe("Planned on the 2006 map — shown on the 1992 map.");
    expect(f.models.mapChoice.get()).toEqual({ map: "year", year: 2006 });
    expect(sets.length).toBe(0);
  });

  test("a year trip whose disc cannot be read shows no roads, never the map before it", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: on("atlas-1992") }));
    // The window opened on the user's built-in map.
    const f = fakeModels("base");
    f.models.engine.showEdition = (id: string) => {
      f.calls.shown.push(id);
      return id === "atlas-1992" ? Promise.reject(new Error("unreadable")) : Promise.resolve(true);
    };
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"]));
    await settle();
    expect(f.calls.shown).toEqual(["atlas-1992", "none"]);
    expect(f.models.edition.get()).toBe("none");
    // The disc is installed: the note says it could not be read.
    expect(binding.editionNote.get()).toBe(
      "Planned on the 1992 map — that disc could not be read.",
    );
    expect(sets.length).toBe(0);
  });

  test("Detailed whose disc cannot be read keeps the map it has", async () => {
    const { doc } = fakeDoc(tripValue({ map: on("atlas-data") }));
    const f = fakeModels("base");
    f.models.engine.showEdition = (id: string) => {
      f.calls.shown.push(id);
      return Promise.resolve(id !== "atlas-data");
    };
    bindTrip(doc, f.models, env(["base", "atlas-data"]));
    await settle();
    expect(f.calls.shown).toEqual(["atlas-data"]);
    expect(f.models.edition.get()).toBe("base");
  });

  test("opened settles only once the trip's own map is shown", async () => {
    const { doc } = fakeDoc(tripValue({ map: { map: "year", year: 1850 } }));
    const f = fakeModels();
    let release: (ok: boolean) => void = () => {};
    f.models.engine.showEdition = (id: string) => {
      f.calls.shown.push(id);
      return new Promise<boolean>((r) => (release = r));
    };
    const binding = bindTrip(doc, f.models, env(["base"]));
    let settled = false;
    void binding.opened.then(() => (settled = true));
    await settle();
    expect(f.calls.shown).toEqual(["none"]);
    expect(settled).toBe(false);
    release(true);
    await settle();
    expect(settled).toBe(true);
    expect(f.models.edition.get()).toBe("none");
  });

  test("a settle from a road-less year onto an installed one never says the disc could not be read", async () => {
    const { doc } = fakeDoc(tripValue({ map: { map: "year", year: 1985 } }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"]));
    await settle();
    expect(f.models.edition.get()).toBe("none");
    // The Layers timeline settles on 1992: the edit lands before the show.
    f.models.mapChoice.set({ map: "year", year: 1992 });
    binding.edited("Year", "map");
    expect(binding.editionNote.get()).not.toContain("could not be read");
    // The show resolves: the 1992 map is the trip's own.
    f.models.edition.set("atlas-1992");
    binding.mapShown();
    expect(binding.editionNote.get()).toBeNull();
  });

  test("a year before every edition shows no roads, with no note", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: { map: "year", year: 1850 } }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992"]));
    await settle();
    expect(f.calls.shown).toEqual(["none"]);
    expect(binding.editionNote.get()).toBeNull();
    expect(sets.length).toBe(0);
  });

  test("a trip on a year shows the latest installed edition at or before it", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: { map: "year", year: 2001 } }));
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env(["base", "atlas-1992", "atlas-2006"]));
    await settle();
    expect(f.calls.shown).toEqual(["atlas-1992"]);
    expect(binding.editionNote.get()).toBe("Planned on the 2001 map — shown on the 1992 map.");
    expect(f.models.mapChoice.get()).toEqual({ map: "year", year: 2001 });
    expect(sets.length).toBe(0);
  });
});

test("legacy pushpins and views become trip items", () => {
  let n = 0;
  const out = legacyItems(
    [{ lon: -90, lat: 40, label: "Home" }, { lon: "x" }],
    [{ id: "old", name: "Chicago", cx: 1, cy: 2, scale: 3 }, null],
    () => `id${String(++n)}`,
  );
  expect(out.pins).toEqual([{ id: "id1", lon: -90, lat: 40, label: "Home", n: 1 }]);
  expect(out.views).toEqual([{ id: "id2", name: "Chicago", cx: 1, cy: 2, scale: 3 }]);
});

test("legacy items are held to the trip file's caps", () => {
  let n = 0;
  const pins = Array.from({ length: MAX_PINS + 5 }, () => ({
    lon: 1,
    lat: 2,
    label: "x".repeat(5000),
  }));
  const views = Array.from({ length: MAX_VIEWS + 5 }, (_, i) => ({
    name: `v${String(i)}`,
    cx: 1,
    cy: 2,
    scale: 3,
  }));
  const out = legacyItems(pins, views, () => `id${String(++n)}`);
  expect(out.pins.length).toBe(MAX_PINS);
  expect(requiredFixtureValue(out.pins[0], "out.pins[0]").label.length).toBe(MAX_STRING);
  expect(out.views.length).toBe(MAX_VIEWS);
  expect(new Set([...out.pins, ...out.views].map((x) => x.id)).size).toBe(MAX_PINS + MAX_VIEWS);
});

describe("edits write only their own keys", () => {
  const keysOf = (v: JsonValue) => v as Record<string, JsonValue>;
  const diff = (a: JsonValue, b: JsonValue) => {
    const ao = keysOf(a);
    const bo = keysOf(b);
    return [...new Set([...Object.keys(ao), ...Object.keys(bo)])]
      .filter((k) => JSON.stringify(ao[k]) !== JSON.stringify(bo[k]))
      .sort();
  };
  const fallbackTrip = (): JsonValue => {
    // As a hand-written trip: no settings, planned on 1992, a place row.
    const v = { ...keysOf(tripValue({ map: on("atlas-1992") })) };
    delete v.settings;
    v.stops = [
      {
        id: "a",
        source: { kind: "place", query: "Hartford" },
        resolved: { lon: -72.6, lat: 41.7, label: "Hartford" },
        resolvedOn: "atlas-1992",
      },
      {
        id: "b",
        source: { kind: "point", lon: -105, lat: 39.7, label: "Denver" },
        resolved: { lon: -105, lat: 39.7, label: "Denver" },
        resolvedOn: "atlas-1992",
      },
    ];
    return v;
  };

  test("on the 1992 trip without its disc, a radius changes only measure keys and view", async () => {
    const opened = fallbackTrip();
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    // The re-resolve on the road-less map (the built-in places) ran and wrote nothing.
    expect(
      requiredFixtureValue(f.models.stops.snapshot()[0], "f.models.stops.snapshot()[0]").resolvedOn,
    ).toBe("none");
    f.measure([measure("m1", 1)]);
    expect(sets.length).toBe(1);
    expect(diff(opened, requiredFixtureValue(sets[0], "sets[0]").value)).toEqual([
      "measure:m1",
      "view",
    ]);
  });

  test("a peer-style re-resolve then a pin drop sends no stops change", async () => {
    const opened = tripValue();
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.models.stops.reresolve("atlas-data");
    f.dropPin([pin("p1", 1)]);
    expect(diff(opened, requiredFixtureValue(sets[0], "sets[0]").value)).toEqual([
      "pin:p1",
      "view",
    ]);
    // A removed pin's key goes.
    f.dropPin([]);
    expect(diff(opened, requiredFixtureValue(sets[1], "sets[1]").value)).toEqual(["view"]);
  });

  test("a new draft's first edit says what it is", async () => {
    const { doc, sets } = fakeDoc({});
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.models.stops.add();
    expect(Object.keys(keysOf(requiredFixtureValue(sets[0], "sets[0]").value)).sort()).toEqual(
      [
        "edition",
        "format",
        "map",
        "mapEdition",
        "roundTrip",
        "stops",
        "version",
        "view",
        "year",
      ].sort(),
    );
  });

  test("an incoming value keeps note keys it does not touch, and edits keep them too", async () => {
    const opened = {
      ...keysOf(tripValue()),
      "note:n1": { kind: "text", at: [1, 2], text: "x", n: 1 },
    };
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.dropPin([pin("p1", 1)]);
    expect(keysOf(requiredFixtureValue(sets[0], "sets[0]").value)["note:n1"]).toEqual(
      requiredFixtureValue(opened["note:n1"], 'opened["note:n1"]'),
    );
  });
});

describe("incoming values apply only what changed", () => {
  const ADDR = "199 Cow Hill Rd, Clinton, CT";
  const answers = () => {
    const calls: { answer(a: AddressAnswer | null): void }[] = [];
    return {
      calls,
      lookupAddress: () =>
        new Promise<AddressAnswer | null>((resolve) => calls.push({ answer: resolve })),
    };
  };
  const cow = {
    id: "addr:1",
    label: "199 Cow Hill Rd",
    detail: "Clinton, CT 06413",
    marks: [],
    lon: -72.55,
    lat: 41.32,
  };

  test("undo of a pin while an address lookup is pending keeps the stop edit", async () => {
    const a = answers();
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels("base", { count: 0 }, a.lookupAddress);
    bindTrip(doc, f.models, env());
    await settle();
    const before = doc.value;
    f.dropPin([pin("p1", 1)]);
    f.models.stops.setSource("a", { kind: "place", query: ADDR });
    expect(f.models.stops.pendingEdits()).toBe(true);
    doc.remote(before); // Undo the pin
    expect(f.calls.pins).toEqual([]);
    expect(f.models.stops.pendingEdits()).toBe(true);
    requiredFixtureValue(a.calls[0], "a.calls[0]").answer({ kind: "hits", hits: [cow] } as never);
    await settle();
    expect(sets.map((s) => s.label)).toEqual(["Drop Pushpin", "Change Stop A"]);
    const last = requiredFixtureValue(sets[1], "sets[1]").value as Record<string, JsonValue>;
    expect(Object.keys(last).some((k) => k.startsWith("pin:"))).toBe(false);
    expect(
      requiredFixtureValue(
        (last.stops as { source: { query?: string } }[])[0],
        "(last.stops as { source: { query?: string } }[])[0]",
      ).source.query,
    ).toBe(ADDR);
  });

  test("a peer value that changes the stops discards a waiting stop edit", async () => {
    const a = answers();
    const lines: unknown[][] = [];
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels("base", { count: 0 }, a.lookupAddress);
    bindTrip(doc, f.models, { ...env(), debug: (...l: unknown[]) => void lines.push(l) });
    await settle();
    f.models.stops.setSource("a", { kind: "place", query: ADDR });
    const t = emptyTrip(DEFAULT_TRIP, on("base"));
    doc.remote(encodeTrip(t, ALL));
    expect(f.models.stops.pendingEdits()).toBe(false);
    requiredFixtureValue(a.calls[0], "a.calls[0]").answer({ kind: "hits", hits: [cow] } as never);
    await settle();
    expect(sets.length).toBe(0);
    expect(lines.some((l) => l[0] === "skipped write")).toBe(true);
  });
});

test("the legacy import adds pins, views and view and nothing else", () => {
  const v = withLegacyItems(
    { format: "yore.atlas.trip", version: 1, stops: [] },
    { pins: [pin("p1", 1)], views: [] },
    { cx: 1, cy: 2, scale: 3 },
  ) as Record<string, JsonValue>;
  expect(Object.keys(v).sort()).toEqual(
    ["format", "pin:p1", "stops", "version", "view", "views"].sort(),
  );
});

describe("fix round 1", () => {
  test("edit, Undo, Redo of the newest step: the models follow", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    const v0 = doc.value;
    f.models.stops.add();
    const v1 = doc.value; // the very object the binding wrote
    doc.remote(v0); // Undo
    expect(f.models.stops.stops.get().length).toBe(2);
    doc.remote(v1); // Redo restores that same object
    expect(f.models.stops.stops.get().length).toBe(3);
    expect(sets.length).toBe(1);
    // The next edit builds on the redone trip.
    f.models.stops.add();
    expect(
      (requiredFixtureValue(sets[1], "sets[1]").value as { stops: unknown[] }).stops.length,
    ).toBe(4);
  });

  test("a History jump back to the newest step after two Undos", async () => {
    const { doc } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    const v0 = doc.value;
    f.models.stops.add();
    f.models.stops.add();
    const v2 = doc.value;
    doc.remote(v0);
    expect(f.models.stops.stops.get().length).toBe(2);
    doc.remote(v2);
    expect(f.models.stops.stops.get().length).toBe(4);
  });

  test("an incoming value that changes the stops says so; one that does not, does not", async () => {
    let applied = 0;
    const { doc } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, { ...env(), stopsApplied: () => void applied++ });
    await settle();
    expect(applied).toBe(0); // not on open
    const v0 = doc.value;
    f.dropPin([pin("p1", 1)]);
    doc.remote(v0); // pins only
    expect(applied).toBe(0);
    f.models.stops.add();
    doc.remote(v0); // stops
    expect(applied).toBe(1);
  });

  test("an edition pick on a read-only trip changes nothing", async () => {
    const { doc, sets } = fakeDoc(tripValue({ map: on("atlas-1992") }), false);
    const f = fakeModels();
    const binding = bindTrip(doc, f.models, env());
    await settle();
    const note = binding.editionNote.get();
    expect(note).not.toBeNull();
    f.models.edition.set("atlas-data");
    f.models.mapChoice.set(on("atlas-data"));
    binding.edited("Map", "map");
    expect(binding.editionNote.get()).toBe(note);
    doc.share(true);
    f.dropPin([pin("p1", 1)]);
    expect((requiredFixtureValue(sets[0], "sets[0]").value as { edition: string }).edition).toBe(
      "atlas-1992",
    );
  });

  test("dispose twice is harmless", () => {
    const { doc } = fakeDoc(tripValue());
    const binding = bindTrip(doc, fakeModels().models, env());
    binding.dispose();
    binding.dispose();
  });
});

describe("annotations", () => {
  const keysOf = (v: JsonValue) => v as Record<string, JsonValue>;
  const diff = (a: JsonValue, b: JsonValue) => {
    const ao = keysOf(a);
    const bo = keysOf(b);
    return [...new Set([...Object.keys(ao), ...Object.keys(bo)])]
      .filter((k) => JSON.stringify(ao[k]) !== JSON.stringify(bo[k]))
      .sort();
  };

  test("an annotation edit writes only its note key and view; a delete removes it", async () => {
    const opened = tripValue();
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.annotate([line("n1", 1)], "Draw Line");
    expect(requiredFixtureValue(sets.at(-1), "sets.at(-1)").label).toBe("Draw Line");
    expect(diff(opened, requiredFixtureValue(sets[0], "sets[0]").value)).toEqual([
      "note:n1",
      "view",
    ]);
    expect(keysOf(requiredFixtureValue(sets[0], "sets[0]").value)["note:n1"]).toEqual({
      kind: "line",
      points: [
        [-90, 40],
        [-89, 41],
      ],
      n: 1,
    });
    f.annotate([], "Delete Annotation");
    expect(diff(opened, requiredFixtureValue(sets[1], "sets[1]").value)).toEqual(["view"]);
  });

  test("opening and incoming values load annotations without writing", async () => {
    const opened = {
      ...keysOf(tripValue()),
      "note:n1": { kind: "text", at: [1, 2], text: "x", n: 1 },
    };
    const { doc, sets } = fakeDoc(opened);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    expect(f.calls.annotations.map((a) => a.id)).toEqual(["n1"]);
    const before = f.calls.annotationSets;
    // A value that leaves the notes alone does not reload them.
    doc.remote({ ...opened, roundTrip: true });
    expect(f.calls.annotationSets).toBe(before);
    doc.remote({
      ...opened,
      "note:n2": {
        kind: "line",
        points: [
          [0, 0],
          [1, 1],
        ],
        n: 2,
      },
    });
    expect(f.calls.annotations.map((a) => a.id)).toEqual(["n1", "n2"]);
    expect(sets.length).toBe(0);
  });

  test("stop, pin, line, then Undo ×3 reverses one thing each", async () => {
    const { doc, sets } = fakeDoc(tripValue());
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    const v0 = doc.value;
    f.models.stops.add();
    const v1 = doc.value;
    f.dropPin([pin("p1", 1)]);
    const v2 = doc.value;
    f.annotate([line("n1", 1)], "Draw Line");
    const v3 = doc.value;
    expect(sets.map((s) => s.label)).toEqual(["Add Stop", "Drop Pushpin", "Draw Line"]);

    doc.remote(v2);
    expect(f.calls.annotations).toEqual([]);
    expect(f.calls.pins.map((p) => p.id)).toEqual(["p1"]);
    doc.remote(v1);
    expect(f.calls.pins).toEqual([]);
    expect(f.models.stops.stops.get().length).toBe(3);
    doc.remote(v0);
    expect(f.models.stops.stops.get().length).toBe(2);
    // Redo all three.
    doc.remote(v1);
    doc.remote(v2);
    doc.remote(v3);
    expect(f.calls.annotations.map((a) => a.id)).toEqual(["n1"]);
    await settle();
    expect(sets.length).toBe(3);
  });

  test("a read-only trip writes no annotation edit", async () => {
    const { doc, sets } = fakeDoc(tripValue(), false);
    const f = fakeModels();
    bindTrip(doc, f.models, env());
    await settle();
    f.annotate([line("n1", 1)], "Draw Line");
    expect(sets.length).toBe(0);
  });
});

test("two quick Drop Pushpin edits are two Undo steps (the trip kind's own spec)", async () => {
  const files = {
    body: JSON.stringify(tripValue()),
  };
  const open = await openDocumentFile(
    {
      readById: () => Promise.resolve({ body: files.body }),
      writeById: () => Promise.resolve(),
      pathFor: () => Promise.resolve("/Home/Documents/Trips/Road.trip"),
      follow: () => () => {},
      isDraftPath: () => false,
      isWritable: () => true,
      markEdited: () => {},
      isEdited: () => false,
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
    { type: TRIP_KIND.type, content: "json", coalesce: TRIP_KIND.coalesce !== false },
    "app:atlas",
    "9",
    () => null,
  );
  const f = fakeModels();
  bindTrip(open.document, f.models, env());
  await settle();
  f.dropPin([pin("p1", 1)]);
  f.dropPin([pin("p1", 1), pin("p2", 2)]);
  const labels = open.history.timeline().steps.map((s) => s.label);
  expect(labels).toEqual(["Drop Pushpin", "Drop Pushpin"]);
  expect(open.history.undo()).toBe(true);
  expect(f.calls.pins.map((p) => p.id)).toEqual(["p1"]);
  expect(open.history.undo()).toBe(true);
  expect(f.calls.pins).toEqual([]);
});

test("a host's trip from a newer Atlas leaves the trip as it was and says so", async () => {
  const { doc, sets } = fakeDoc(tripValue());
  const f = fakeModels();
  const binding = bindTrip(doc, f.models, env());
  await settle();
  expect(binding.editionNote.get()).toBeNull();
  const warn = console.warn;
  console.warn = () => {};
  try {
    doc.remote({ ...(tripValue() as object), version: 2 });
  } finally {
    console.warn = warn;
  }
  await settle();
  expect(binding.editionNote.get()).toBe(
    "This trip was saved by a newer Atlas (version 2). This window shows the trip as it was before.",
  );
  expect(f.models.stops.stops.get().length).toBe(2);
  expect(sets.length).toBe(0);
});

test("a peer that cannot read its host's newer trip edits nothing until it can", async () => {
  const { doc, sets } = fakeDoc(tripValue());
  const f = fakeModels();
  const binding = bindTrip(doc, f.models, env());
  await settle();
  const warn = console.warn;
  console.warn = () => {};
  try {
    doc.remote({ ...(tripValue() as object), version: 2 });
  } finally {
    console.warn = warn;
  }
  await settle();
  expect(binding.editable.get()).toBe(false);
  expect(f.calls.editable.at(-1)).toBe(false);
  f.dropPin([pin("p1", 1)]);
  binding.edited("Route Options", "options");
  expect(sets.length).toBe(0);
  doc.remote(tripValue());
  await settle();
  expect(binding.editable.get()).toBe(true);
  expect(f.calls.editable.at(-1)).toBe(true);
  f.dropPin([pin("p1", 1)]);
  expect(sets.length).toBe(1);
});

test("a bad value right after a good one: the good one still lands, the note says why", async () => {
  const { doc } = fakeDoc(tripValue());
  const f = fakeModels();
  const binding = bindTrip(doc, f.models, env(["base", "atlas-data"]));
  await settle();
  const t = tripValue({ map: on("atlas-data") }) as Record<string, JsonValue>;
  const stops = t.stops as JsonValue[];
  doc.remote({
    ...t,
    stops: [...stops, requiredFixtureValue(stops[0], "stops[0]")].map((s, i) => ({
      ...(s as object),
      id: `s${String(i)}`,
    })),
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    doc.remote({ ...t, version: 2 });
  } finally {
    console.warn = warn;
  }
  await settle();
  expect(f.models.edition.get()).toBe("atlas-data");
  expect(f.models.stops.stops.get().length).toBe(3);
  expect(binding.editionNote.get()).toContain("newer Atlas (version 2)");
  // A value that applies again clears it.
  doc.remote(tripValue({ map: on("atlas-data") }));
  await settle();
  expect(binding.editionNote.get()).toBeNull();
});

test("the edition note tells an unreadable disc from a missing one", () => {
  expect(editionNoteText("atlas-1992", "none")).toBe(
    "Planned on the 1992 map — that disc is not installed here.",
  );
  expect(editionNoteText("atlas-1992", "none", "atlas-1992")).toBe(
    "Planned on the 1992 map — that disc could not be read.",
  );
  expect(editionNoteText("atlas-2000", "none", "atlas-1992")).toBe(
    "Planned on the 2000 map — the 1992 disc could not be read.",
  );
  expect(editionNoteText("atlas-2000", "atlas-1992")).toBe(
    "Planned on the 2000 map — shown on the 1992 map.",
  );
});
