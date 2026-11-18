// A trip shared in a YoreLink session (Task 7): two bindings, each over a
// fake document, joined by a relay with the session's semantics — each side
// sends only the top-level keys it changed since it last read or wrote the
// map, the last writer wins per key, and a change reaches the others a
// microtask later as content from elsewhere (`local` false). The generic
// test over the real Session is sdk/lib/documents/internal/value-document.test.ts.

import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { signal } from "../../sdk/std/signal.ts";
import { createStops } from "./stops.ts";
import { rowState } from "./directions-model.ts";
import { bindTrip, editionNoteText, type TripDoc, type TripModels } from "./trip-doc.ts";
import { emptyTrip, encodeTrip, type Trip, type TripPin } from "./trip-file.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import { choiceFromEdition } from "./map-choice.ts";
import type { RouteOptions } from "./router.ts";
import { createViews, type ViewPlace } from "./views.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

/** The map choice an edition id stands for. */
const on = (edition: string) => choiceFromEdition(edition, 2006);

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

type Units = Record<string, JsonValue>;
const text = (units: Units) =>
  Object.fromEntries(Object.keys(units).map((k) => [k, JSON.stringify(units[k])]));

/** One fake session: a shared map of top-level keys, and its members. */
function relay() {
  const shared = new Map<string, JsonValue>();
  const members: { deliver(): void }[] = [];
  const stats = { writes: 0 };

  function member(editable: boolean) {
    let seen: Record<string, string> = {};
    let pending = false;
    const changes: ((e: { local: boolean }) => void)[] = [];
    const shares: (() => void)[] = [];
    const sets: { value: JsonValue; label: string }[] = [];
    const read = (): Units => {
      const units: Units = {};
      for (const [k, v] of shared) units[k] = v;
      seen = text(units);
      return units;
    };
    const write = (value: JsonValue): void => {
      const units = value as Units;
      const next = text(units);
      for (const k of Object.keys(next))
        if (seen[k] !== next[k]) {
          shared.set(k, requiredFixtureValue(units[k], "units[k]"));
          stats.writes++;
        }
      for (const k of Object.keys(seen))
        if (!(k in next)) {
          shared.delete(k);
          stats.writes++;
        }
      seen = next;
      for (const m of members) if (m !== me) m.deliver();
    };
    const doc = {
      value: {} as JsonValue,
      editable,
      set(v: JsonValue, label: string) {
        if (!doc.editable) throw new Error("read only");
        sets.push({ value: v, label });
        doc.value = v;
        write(v);
        for (const fn of changes) fn({ local: true });
      },
      onChange: (fn: (e: { local: boolean }) => void) => void changes.push(fn),
      onShareChange: (fn: () => void) => void shares.push(fn),
      /** The host's verification arrived (or was lost). */
      verify(on: boolean) {
        doc.editable = on;
        for (const fn of shares) fn();
      },
      /** A peer joining reads the session's map as it is. */
      join: () => {
        me.deliver();
      },
      /** The host shares what it has. */
      host(value: JsonValue) {
        doc.value = value;
        write(value);
      },
    };
    const me = {
      deliver() {
        if (pending) return;
        pending = true;
        queueMicrotask(() => {
          pending = false;
          doc.value = read();
          for (const fn of changes) fn({ local: false });
        });
      },
    };
    members.push(me);
    return { doc: doc as TripDoc & typeof doc, sets };
  }
  return { member, stats, shared };
}

function fakeModels(start = "base", lookups = { count: 0 }, held?: (() => void)[]) {
  let n = 0;
  const stops = createStops({
    lookup: (q) => {
      lookups.count++;
      // "Later…": the shown edition's index is not here yet (the row waits).
      if (q.toLowerCase().startsWith("later")) return null;
      return q.toLowerCase().startsWith("hart")
        ? [{ id: "h", label: "Hartford, CT", detail: "", lon: -72.7, lat: 41.8 }]
        : [];
    },
    newId: () => `stop-new-${String(++n)}`,
  });
  const views = createViews({ newId: () => `view-new-${String(++n)}` });
  const pinFns: ((p: TripPin[], l: string) => void)[] = [];
  const calls = {
    shown: [] as string[],
    editable: [] as boolean[],
    restored: [] as ViewPlace[],
    pins: [] as TripPin[],
  };
  const models: TripModels = {
    stops,
    views,
    engine: {
      setPins: (p) => void (calls.pins = p.slice()),
      onPinsEdit: (fn) => {
        pinFns.push(fn);
        return () => {};
      },
      setAnnotations: () => {},
      onAnnotationsEdit: () => () => {},
      setMeasures: () => {},
      onMeasuresEdit: () => () => {},
      currentView: () => ({ cx: 1, cy: 2, scale: 3 }),
      restoreView: (v) => void calls.restored.push(v),
      setEditable: (on) => void calls.editable.push(on),
      showEdition: async (id) => {
        calls.shown.push(id);
        // A test holding the map's switch releases each one itself.
        if (held) await new Promise<void>((r) => held.push(r));
        return id === "base" || id === "none" || id === start;
      },
    },
    options: signal<RouteOptions>({
      objective: "quickest",
      avoidTolls: false,
      avoidFerries: false,
    }),
    settings: signal({ ...DEFAULT_TRIP }),
    edition: signal(start),
    mapChoice: signal(on(start)),
  };
  return {
    models,
    calls,
    /** The engine's own pin edit: the pins it had, and one more. */
    dropPin(p: TripPin) {
      const next = [...calls.pins, p];
      calls.pins = next;
      for (const fn of pinFns) fn(next, "Drop Pushpin");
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

const pin = (id: string, n: number): TripPin => ({ id, lon: -90, lat: 40, label: id, n });

/** A host sharing `value` and a peer that joined it, both bound. */
async function shared(value: JsonValue, peerEdition = "base", installed = ["base"]) {
  const r = relay();
  const host = r.member(true);
  host.doc.value = value;
  const hostModels = fakeModels();
  const hostBinding = bindTrip(host.doc, hostModels.models, env());
  host.doc.host(value);
  const peer = r.member(false);
  const lookups = { count: 0 };
  const peerModels = fakeModels(peerEdition, lookups);
  const peerBinding = bindTrip(peer.doc, peerModels.models, env(installed));
  const hostWrites = r.stats.writes;
  peer.doc.join();
  await settle();
  return { r, host, peer, hostModels, peerModels, hostBinding, peerBinding, lookups, hostWrites };
}

describe("a shared trip", () => {
  test("a peer cannot edit before the host is verified", async () => {
    const s = await shared(tripValue());
    expect(s.peerBinding.editable.get()).toBe(false);
    expect(s.peerModels.calls.editable).toEqual([false]);
    // Nothing the peer does is written while it waits.
    s.peerModels.dropPin(pin("x", 1));
    expect(s.peer.sets.length).toBe(0);
    s.peer.doc.verify(true);
    expect(s.peerBinding.editable.get()).toBe(true);
    expect(s.peerModels.calls.editable).toEqual([false, true]);
  });

  test("pins added at once on both sides both survive", async () => {
    const s = await shared(tripValue());
    expect(s.peerModels.models.stops.stops.get().map((x) => x.id)).toEqual(["a", "b"]);
    s.peer.doc.verify(true);
    // One tick: each adds a pin the other has not seen.
    s.hostModels.dropPin(pin("a", 1));
    s.peerModels.dropPin(pin("b", 1));
    await settle();
    expect(s.hostModels.calls.pins.map((p) => p.id)).toEqual(["a", "b"]);
    expect(s.peerModels.calls.pins.map((p) => p.id)).toEqual(["a", "b"]);
    expect([...s.r.shared.keys()].filter((k) => k.startsWith("pin:")).sort()).toEqual([
      "pin:a",
      "pin:b",
    ]);
  });

  test("a peer's re-resolve sends nothing", async () => {
    const s = await shared(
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
    // Joining applied the host's trip on the peer's road-less map (it lacks
    // 1992), which looked Hartford up again — and wrote nothing.
    expect(s.lookups.count).toBeGreaterThan(0);
    expect(
      requiredFixtureValue(
        s.peerModels.models.stops.snapshot()[0],
        "s.peerModels.models.stops.snapshot()[0]",
      ).resolvedOn,
    ).toBe("none");
    expect(s.r.stats.writes).toBe(s.hostWrites);
    // Nor once it may edit, until the user edits.
    s.peer.doc.verify(true);
    await settle();
    expect(s.r.stats.writes).toBe(s.hostWrites);
    expect(s.peer.sets.length).toBe(0);
    // The host's next edit still reaches the peer, and its stops stay the peer's.
    s.hostModels.dropPin(pin("h", 1));
    await settle();
    expect(s.r.stats.writes - s.hostWrites).toBe(2); // pin:h and view, the host's
    expect(s.peerModels.calls.pins.map((p) => p.id)).toEqual(["h"]);
    expect(s.peer.sets.length).toBe(0);
  });

  test("remote view never moves the map", async () => {
    const s = await shared(tripValue());
    s.hostModels.models.stops.add();
    await settle();
    expect(s.peerModels.models.stops.stops.get().length).toBe(3);
    // The trip's view came with it, and was not applied.
    expect(s.peerModels.calls.restored).toEqual([]);
    s.peer.doc.verify(true);
    s.peerModels.dropPin(pin("p", 1));
    await settle();
    // The host restored only its own view, when the trip opened.
    expect(s.hostModels.calls.restored).toEqual([{ cx: 10, cy: 20, scale: 30 }]);
    expect(s.hostModels.calls.pins.map((p) => p.id)).toEqual(["p"]);
  });

  test("an edition the peer lacks shows no roads there and notes it", async () => {
    const s = await shared(tripValue({ map: on("atlas-1992") }));
    expect(s.peerModels.models.edition.get()).toBe("none");
    expect(s.peerModels.calls.shown.at(-1)).toBe("none");
    expect(s.peerBinding.editionNote.get()).toBe(editionNoteText("atlas-1992", "none"));
    expect(s.peer.sets.length).toBe(0);
  });

  // The window plans the route once incoming stops still being looked up
  // settle (view.ts showStopsRoute): it must see them pending.
  for (const edition of ["base", "atlas-1992"])
    test(`incoming stops still being looked up read as pending (trip on ${edition})`, async () => {
      const r = relay();
      const peer = r.member(true);
      const f = fakeModels("base");
      const seen: string[][] = [];
      bindTrip(peer.doc, f.models, {
        ...env(),
        stopsApplied: () => seen.push(f.models.stops.stops.get().map((s) => rowState(s))),
      });
      await settle();
      const host = r.member(true);
      host.doc.host(
        tripValue({
          map: on(edition),
          stops: [
            {
              id: "a",
              source: { kind: "place", query: "Later Town" },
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
      await settle();
      expect(seen).toEqual([["pending", "resolved"]]);
      expect(peer.sets.length).toBe(0);
    });

  test("a peer that joins with the trip already there opens it at its view", async () => {
    // The real join reads the session before the window binds (the
    // browser's peer logs `open [format, …, view]`): that is an open, so the
    // saved view applies once, as for a file (ruling 4); later views never do.
    const r = relay();
    const host = r.member(true);
    host.doc.host(tripValue());
    const peer = r.member(false);
    peer.doc.value = tripValue();
    const f = fakeModels();
    bindTrip(peer.doc, f.models, env());
    await settle();
    expect(f.calls.restored).toEqual([{ cx: 10, cy: 20, scale: 30 }]);
    host.doc.host(tripValue({ view: { cx: 7, cy: 7, scale: 7 } }));
    await settle();
    expect(f.calls.restored.length).toBe(1);
  });

  test("a stop edit waiting on its lookup when the host leaves is dropped", async () => {
    const s = await shared(tripValue());
    s.peer.doc.verify(true);
    const stops = s.peerModels.models.stops;
    stops.setSource("a", { kind: "place", query: "Later Town" });
    expect(stops.pendingEdits()).toBe(true);
    s.peer.doc.verify(false);
    expect(stops.pendingEdits()).toBe(false);
    expect(stops.snapshot().map((x) => x.source)).toEqual(
      (tripValue() as { stops: { source: unknown }[] }).stops.map((x) => x.source),
    );
    expect(s.peer.sets.length).toBe(0);
  });

  test("stops replaced by a value whose edition change is superseded still reach the window", async () => {
    const r = relay();
    const peer = r.member(true);
    const held: (() => void)[] = [];
    const f = fakeModels("base", { count: 0 }, held);
    let applied = 0;
    bindTrip(peer.doc, f.models, { ...env(), stopsApplied: () => void applied++ });
    requiredFixtureValue(held.shift(), "held.shift()")();
    await settle();
    const host = r.member(true);
    // The trip arrives (stops, on 1992), then the edition changes again
    // before the map has switched for the first.
    host.doc.host(tripValue({ map: on("atlas-1992") }));
    await settle();
    host.doc.host(tripValue({ map: on("atlas-2000") }));
    await settle();
    expect(held).toHaveLength(2);
    for (const release of held.splice(0)) release();
    await settle();
    expect(applied).toBe(1);
  });

  test("the stops put back when the host leaves reach the window", async () => {
    const r = relay();
    const host = r.member(true);
    host.doc.host(tripValue());
    const peer = r.member(true);
    const f = fakeModels();
    let applied = 0;
    bindTrip(peer.doc, f.models, { ...env(), stopsApplied: () => void applied++ });
    peer.doc.join();
    await settle();
    const before = applied;
    f.models.stops.setSource("a", { kind: "place", query: "Later Town" });
    peer.doc.verify(false);
    expect(applied).toBe(before + 1);
  });
});
