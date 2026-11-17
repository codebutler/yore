import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { effect, root } from "../../sdk/std/signal.ts";
import type { AddressAnswer } from "./address-answer.ts";
import {
  type Candidate,
  createStops,
  loadTrip,
  optimizeOrder,
  ROW_CHOICES,
  saveTrip,
} from "./stops.ts";
import type { TripStop } from "./trip-file.ts";
import { DEFAULT_TRIP } from "./trip.ts";

/** Distance matrix of points on a line. */
function lineDist(xs: number[]): Float64Array {
  const n = xs.length;
  const d = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      d[i * n + j] = Math.abs(
        requiredFixtureValue(xs[i], "expected xs[i]") -
          requiredFixtureValue(xs[j], "expected xs[j]"),
      );
  return d;
}

describe("optimizeOrder", () => {
  test("optimize keeps ends and beats input order on a zig-zag", () => {
    const xs = [0, 50, 10, 40, 20, 30, 60];
    const order = optimizeOrder(lineDist(xs), xs.length);
    expect(order[0]).toBe(0);
    expect(order[order.length - 1]).toBe(xs.length - 1);
    expect([...order].sort((a, b) => a - b)).toEqual(xs.map((_, i) => i));
    const len = (o: number[]) =>
      o.reduce(
        (t, v, i) =>
          i
            ? t +
              Math.abs(
                requiredFixtureValue(xs[v], "expected xs[v]") -
                  requiredFixtureValue(
                    xs[requiredFixtureValue(o[i - 1], "expected o[i - 1]")],
                    'expected xs[requiredFixtureValue(o[i - 1], "expected o[i - 1]")]',
                  ),
              )
            : 0,
        0,
      );
    expect(len(order)).toBeLessThan(len(xs.map((_, i) => i)));
    expect(len(order)).toBe(60);
  });

  test("optimize is a no-op for ≤ 3 stops", () => {
    for (const n of [0, 1, 2, 3]) {
      const xs = Array.from({ length: n }, (_, i) => (i * 7) % 5);
      expect(optimizeOrder(lineDist(xs), n)).toEqual(xs.map((_, i) => i));
    }
  });
});

const cand = (label: string, i = 0): Candidate => ({
  id: `${label}-${String(i)}`,
  label,
  detail: "",
  lon: -90 + i,
  lat: 38 + i,
});
const ids = (m: ReturnType<typeof createStops>) => m.stops.get().map((s) => s.id);

describe("stop list", () => {
  test("new stop list has A and B empty", () => {
    const m = createStops({ lookup: () => [] });
    const s = m.stops.get();
    expect(s.length).toBe(2);
    expect(s.every((x) => x.resolved === null && x.candidates.length === 0)).toBe(true);
    expect(requiredFixtureValue(s[0], "expected s[0]").id).not.toBe(
      requiredFixtureValue(s[1], "expected s[1]").id,
    );
  });

  test("add inserts before the last stop; remove keeps two", () => {
    const m = createStops({ lookup: () => [] });
    const [a, b] = ids(m);
    m.add();
    const [, c] = ids(m);
    expect(ids(m)).toEqual([
      requiredFixtureValue(a, "expected a"),
      requiredFixtureValue(c, "expected c"),
      requiredFixtureValue(b, "expected b"),
    ]);
    m.remove(requiredFixtureValue(c, "expected c"));
    m.setSource(requiredFixtureValue(a, "expected a"), {
      kind: "point",
      lon: 1,
      lat: 2,
      label: "x",
    });
    m.remove(requiredFixtureValue(b, "expected b"));
    expect(m.stops.get().length).toBe(2);
    expect(requiredFixtureValue(m.stops.get()[1], "expected m.stops.get()[1]").id).toBe(
      requiredFixtureValue(b, "expected b"),
    );
    m.setSource(requiredFixtureValue(a, "expected a"), { kind: "place", query: "" });
    m.add();
    expect(new Set([a, b, c, ...ids(m)]).size).toBe(4);
  });

  test("reverse", () => {
    const m = createStops({ lookup: () => [] });
    m.add();
    const before = ids(m);
    m.reverse();
    expect(ids(m)).toEqual([...before].reverse());
  });

  test("move", () => {
    const m = createStops({ lookup: () => [] });
    m.add();
    m.add();
    const [a, b, c, d] = ids(m);
    m.move(requiredFixtureValue(a, "expected a"), 2);
    expect(ids(m)).toEqual([
      requiredFixtureValue(b, "expected b"),
      requiredFixtureValue(c, "expected c"),
      requiredFixtureValue(a, "expected a"),
      requiredFixtureValue(d, "expected d"),
    ]);
  });

  test("single candidate resolves; point resolves directly", () => {
    const m = createStops({ lookup: () => [cand("Denver, CO")] });
    const [a, b] = ids(m);
    m.setSource(requiredFixtureValue(a, "expected a"), { kind: "place", query: "denv" });
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved).toEqual({
      lon: -90,
      lat: 38,
      label: "Denver, CO",
    });
    m.setSource(requiredFixtureValue(b, "expected b"), {
      kind: "point",
      lon: 3,
      lat: 4,
      label: "Pin",
    });
    expect(requiredFixtureValue(m.stops.get()[1], "expected m.stops.get()[1]").resolved).toEqual({
      lon: 3,
      lat: 4,
      label: "Pin",
    });
  });

  test("ambiguous place keeps candidates and stays unresolved", () => {
    const list = [
      cand("Springfield, IL", 0),
      cand("Springfield, MO", 1),
      cand("Springfield, MA", 2),
    ];
    const m = createStops({ lookup: () => list });
    const [a] = ids(m);
    m.setSource(requiredFixtureValue(a, "expected a"), { kind: "place", query: "Springfield" });
    const s = requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]");
    expect(s.candidates.length).toBe(3);
    expect(s.resolved).toBeNull();
    m.resolve(requiredFixtureValue(a, "expected a"), 1);
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Springfield, MO");
  });

  test("exact label match wins over other candidates; none leaves unresolved", () => {
    const list = [cand("Denver, CO", 0), cand("Denver, NC", 1)];
    const m = createStops({ lookup: (q) => (q === "zzz" ? [] : list) });
    const [a, b] = ids(m);
    m.setSource(requiredFixtureValue(a, "expected a"), { kind: "place", query: "denver, co" });
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Denver, CO");
    m.setSource(requiredFixtureValue(b, "expected b"), { kind: "place", query: "zzz" });
    expect(requiredFixtureValue(m.stops.get()[1], "expected m.stops.get()[1]").resolved).toBeNull();
    expect(requiredFixtureValue(m.stops.get()[1], "expected m.stops.get()[1]").candidates).toEqual(
      [],
    );
  });

  test("round trip flag appends the first stop to the request points", () => {
    const m = createStops({ lookup: () => [] });
    const [a, b] = ids(m);
    m.setSource(requiredFixtureValue(a, "expected a"), {
      kind: "point",
      lon: 1,
      lat: 1,
      label: "A",
    });
    m.setSource(requiredFixtureValue(b, "expected b"), {
      kind: "point",
      lon: 2,
      lat: 2,
      label: "B",
    });
    expect(m.points.get().length).toBe(2);
    m.setRoundTrip(true);
    expect(m.points.get().map((p) => p.label)).toEqual(["A", "B", "A"]);
  });
});

describe("trips", () => {
  const stored: TripStop[] = [
    {
      id: "a1",
      source: { kind: "place", query: "Denver, CO" },
      resolved: { lon: -105, lat: 39.7, label: "Denver, CO" },
      resolvedOn: "atlas-1992",
    },
    { id: "b2", source: { kind: "place", query: "Nowhere" }, resolved: null, resolvedOn: null },
    {
      id: "c3",
      source: { kind: "point", lon: -100, lat: 40, label: "Near Elm" },
      resolved: { lon: -100, lat: 40, label: "Near Elm" },
      resolvedOn: "base",
    },
  ];

  test("load keeps stored places and resolves nothing", () => {
    let lookups = 0;
    const m = createStops({
      lookup: () => {
        lookups++;
        return [];
      },
    });
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    m.load(stored, true);
    expect(lookups).toBe(0);
    expect(labels).toEqual([]);
    expect(ids(m)).toEqual(["a1", "b2", "c3"]);
    expect(m.roundTrip.get()).toBe(true);
    expect(m.points.get().map((p) => p.label)).toEqual(["Denver, CO", "Near Elm", "Denver, CO"]);
    expect(m.snapshot()).toEqual(stored);
  });

  test("user operations report one labelled edit each", () => {
    const m = createStops({ lookup: (q) => (q === "denver" ? [cand("Denver, CO")] : []) });
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    const added = m.add();
    expect(ids(m)[1]).toBe(added);
    m.setSource(added, { kind: "place", query: "denver" });
    m.move(added, 0);
    m.reverse();
    m.setRoundTrip(true);
    m.remove(added);
    expect(labels).toEqual([
      "Add Stop",
      "Change Stop B",
      "Move Stop",
      "Reverse Stops",
      "Round Trip",
      "Remove Stop",
    ]);
    // No-ops report nothing.
    m.setRoundTrip(true);
    m.move(requiredFixtureValue(ids(m)[0], "ids(m)[0]"), 0);
    m.remove("nope");
    // The same source again, and emptying an empty row when two are left.
    const [first, second] = ids(m);
    m.setSource(requiredFixtureValue(first, "first"), { kind: "place", query: "" });
    m.remove(requiredFixtureValue(second, "second"));
    expect(labels.length).toBe(6);
    m.choose(requiredFixtureValue(ids(m)[0], "ids(m)[0]"), cand("Denver, CO"));
    m.applyOrder([...ids(m)].reverse());
    expect(labels.slice(6)).toEqual(["Change Stop A", "Optimize Stops"]);
  });

  test("re-resolving and the index landing report no edit", async () => {
    let ready = false;
    const m = createStops({
      lookup: () => (ready ? [cand("Denver, CO")] : null),
      lookupAddress: () => Promise.resolve<AddressAnswer>({ kind: "hits", hits: [] }),
    });
    m.load(stored, false);
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    m.reresolve("atlas-2006");
    ready = true;
    m.indexLanded("atlas-2006");
    m.indexUnavailable();
    await Promise.resolve();
    expect(labels).toEqual([]);
    expect(requiredFixtureValue(m.stops.get()[0], "m.stops.get()[0]").resolved?.label).toBe(
      "Denver, CO",
    );
    expect(requiredFixtureValue(m.snapshot()[0], "m.snapshot()[0]").resolvedOn).toBe("atlas-2006");
  });

  test("a user's pick records the edition shown", () => {
    let shown = "atlas-1992";
    const m = createStops({ lookup: () => [], edition: () => shown });
    const [a, b] = ids(m);
    m.setSource(requiredFixtureValue(a, "a"), { kind: "point", lon: 1, lat: 2, label: "x" });
    shown = "base";
    m.choose(requiredFixtureValue(b, "b"), cand("Denver, CO"));
    expect(m.snapshot().map((s) => s.resolvedOn)).toEqual(["atlas-1992", "base"]);
  });

  test("a place missing on the shown edition stays in the snapshot", () => {
    const m = createStops({ lookup: () => [] });
    m.load(stored, false);
    m.reresolve("atlas-2006");
    expect(requiredFixtureValue(m.stops.get()[0], "m.stops.get()[0]").missingOn).toBe("2006");
    expect(m.snapshot()[0]).toEqual(requiredFixtureValue(stored[0], "stored[0]"));
  });

  test("newId names new rows", () => {
    let n = 0;
    const m = createStops({ lookup: () => [], newId: () => `id${String(++n)}` });
    expect(ids(m)).toEqual(["id1", "id2"]);
    expect(m.add()).toBe("id3");
    // The default counter counts on from loaded rows.
    const d = createStops({ lookup: () => [] });
    d.load(
      ["stop-1", "stop-2", "stop-3"].map((id) => ({
        id,
        source: { kind: "place", query: "" },
        resolved: null,
        resolvedOn: null,
      })),
      false,
    );
    const fresh = d.add();
    expect(["stop-1", "stop-2", "stop-3"]).not.toContain(fresh);
    // A generator that repeats a loaded id is asked again.
    const queue = ["n1", "n2", "a1", "n3"];
    const r = createStops({ lookup: () => [], newId: () => queue.shift() ?? "zz" });
    r.load(stored, false);
    expect(r.add()).toBe("n3");
  });

  test("a generator that only repeats taken ids throws", () => {
    expect(() => createStops({ lookup: () => [], newId: () => "same" })).toThrow();
  });

  test("Clear Route and add with a source are one edit each", () => {
    const m = createStops({ lookup: () => [] });
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    const id = m.add(1, { kind: "point", lon: 1, lat: 2, label: "Here" });
    expect(requiredFixtureValue(m.stops.get()[1], "m.stops.get()[1]").resolved?.label).toBe("Here");
    m.add();
    m.setRoundTrip(true);
    labels.length = 0;
    m.clear();
    expect(labels).toEqual(["Clear Route"]);
    expect(m.stops.get().length).toBe(2);
    expect(m.stops.get().every((s) => !s.resolved && s.source.kind === "place")).toBe(true);
    expect(m.roundTrip.get()).toBe(false);
    expect(ids(m)).not.toContain(id);
    // Clearing a clear list changes nothing.
    m.clear();
    expect(labels).toEqual(["Clear Route"]);
  });

  test("the same source again keeps the held place and edits nothing", () => {
    const m = createStops({ lookup: () => [] });
    m.load(stored, false);
    m.reresolve("atlas-2006");
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    m.setSource("a1", { kind: "place", query: "Denver, CO" });
    expect(labels).toEqual([]);
    expect(m.snapshot()[0]).toEqual(requiredFixtureValue(stored[0], "stored[0]"));
  });

  test("load keeps a missing resolvedOn null", () => {
    const m = createStops({ lookup: () => [] });
    const row = { ...requiredFixtureValue(stored[0], "stored[0]"), resolvedOn: null };
    m.load([row, requiredFixtureValue(stored[1], "stored[1]")], false);
    expect(requiredFixtureValue(m.snapshot()[0], "m.snapshot()[0]").resolvedOn).toBeNull();
  });

  test("adding a row inside an effect does not subscribe it to the list", () => {
    const m = createStops({ lookup: () => [] });
    let runs = 0;
    const dispose = root((d) => {
      effect(() => {
        runs++;
        if (runs === 1) m.add();
      });
      return d;
    });
    m.add();
    expect(runs).toBe(1);
    dispose();
  });
});

describe("addresses and edition switches", () => {
  const ADDR = "199 Cow Hill Rd, Clinton, CT";
  const cow = {
    id: "addr:1:L:199",
    label: "199 Cow Hill Rd",
    detail: "Clinton, CT 06413",
    marks: [],
    lon: -72.55,
    lat: 41.32,
  };
  /** A lookupAddress whose answers the test hands out. */
  const answers = () => {
    const calls: { query: string; lane: string; answer(a: AddressAnswer | null): void }[] = [];
    return {
      calls,
      lookupAddress: (query: string, lane: string) =>
        new Promise<AddressAnswer | null>((resolve) =>
          calls.push({ query, lane, answer: resolve }),
        ),
    };
  };
  const settled = () => new Promise((r) => setTimeout(r, 0));

  test("address resolves asynchronously", async () => {
    const a = answers();
    const m = createStops({ lookup: () => [], lookupAddress: a.lookupAddress });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: ADDR });
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").pending).toBe(true);
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved).toBeNull();
    expect(a.calls.map((c) => [c.query, c.lane])).toEqual([[ADDR, id]]);
    requiredFixtureValue(a.calls[0], "expected a.calls[0]").answer({ kind: "hits", hits: [cow] });
    await settled();
    const s = requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]");
    expect(s.pending).toBeUndefined();
    expect(s.resolved).toEqual({ lon: -72.55, lat: 41.32, label: "199 Cow Hill Rd, Clinton, CT" });
    // Not found: the answer's sentence, no guess.
    m.setSource(requiredFixtureValue(id, "expected id"), {
      kind: "place",
      query: "99999 Cow Hill Rd, Clinton, CT",
    });
    requiredFixtureValue(a.calls[1], "expected a.calls[1]").answer({
      kind: "notFound",
      year: 1992,
    });
    await settled();
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved).toBeNull();
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").note).toBe(
      "Not found in the 1992 map",
    );
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").missingOn,
    ).toBeUndefined();
  });

  test("late answer for an old query is dropped", async () => {
    const a = answers();
    const m = createStops({
      lookup: () => [cand("Middletown, CT")],
      lookupAddress: a.lookupAddress,
    });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: ADDR });
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "Middletown" });
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Middletown, CT");
    requiredFixtureValue(a.calls[0], "expected a.calls[0]").answer({ kind: "hits", hits: [cow] });
    await settled();
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Middletown, CT");
    // A superseded answer (null) changes nothing either.
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: ADDR });
    requiredFixtureValue(a.calls[1], "expected a.calls[1]").answer(null);
    await settled();
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").pending).toBe(true);
  });

  test("reresolve marks a missing place", async () => {
    let towns = [cand("Haddam, CT"), cand("Middletown, CT", 1)];
    const a = answers();
    const m = createStops({
      lookup: (q) => towns.filter((t) => t.label.startsWith(q)),
      lookupAddress: a.lookupAddress,
    });
    const [first, second] = ids(m);
    const third = m.add(2);
    m.setSource(requiredFixtureValue(first, "expected first"), { kind: "place", query: "Haddam" });
    m.setSource(requiredFixtureValue(second, "expected second"), {
      kind: "point",
      lon: -72.6,
      lat: 41.5,
      label: "41.5, -72.6",
    });
    m.setSource(third, { kind: "place", query: ADDR });
    requiredFixtureValue(a.calls[0], "expected a.calls[0]").answer({ kind: "hits", hits: [cow] });
    await settled();
    expect(m.points.get()).toHaveLength(3);

    // The built-in map has no Haddam and no addresses.
    towns = [cand("Middletown, CT", 1)];
    m.reresolve("base");
    let [h, p, addr] = m.stops.get();
    expect(requiredFixtureValue(h, "expected h").missingOn).toBe("built-in");
    expect(requiredFixtureValue(h, "expected h").resolved).toBeNull();
    expect(requiredFixtureValue(p, "expected p").resolved).toEqual({
      lon: -72.6,
      lat: 41.5,
      label: "41.5, -72.6",
    });
    expect(requiredFixtureValue(addr, "expected addr").pending).toBe(true);
    requiredFixtureValue(a.calls[1], "expected a.calls[1]").answer({ kind: "needTiger" });
    await settled();
    addr = m.stops.get()[2];
    expect(requiredFixtureValue(addr, "expected addr").missingOn).toBe("built-in");
    expect(requiredFixtureValue(addr, "expected addr").note).toBe(
      "Street addresses need a TIGER edition — choose one in Layers.",
    );

    // On 1992 the address is not in that year's ranges: "Not in the 1992 map".
    m.reresolve("atlas-1992");
    requiredFixtureValue(a.calls[2], "expected a.calls[2]").answer({
      kind: "notFound",
      year: 1992,
    });
    await settled();
    expect(requiredFixtureValue(m.stops.get()[2], "expected m.stops.get()[2]").missingOn).toBe(
      "1992",
    );
    expect(
      requiredFixtureValue(m.stops.get()[2], "expected m.stops.get()[2]").note,
    ).toBeUndefined();

    // Back: both find their places again.
    towns = [cand("Haddam, CT"), cand("Middletown, CT", 1)];
    m.reresolve("atlas-2006");
    requiredFixtureValue(a.calls[3], "expected a.calls[3]").answer({ kind: "hits", hits: [cow] });
    await settled();
    [h, p, addr] = m.stops.get();
    expect(requiredFixtureValue(h, "expected h").resolved?.label).toBe("Haddam, CT");
    expect(requiredFixtureValue(h, "expected h").missingOn).toBeUndefined();
    expect(requiredFixtureValue(addr, "expected addr").resolved?.label).toBe(
      "199 Cow Hill Rd, Clinton, CT",
    );
    expect(m.points.get()).toHaveLength(3);
  });

  test("an ambiguous re-resolve keeps the place the row had", () => {
    let towns = [cand("Clinton, CT")];
    const m = createStops({ lookup: () => towns });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "Clinton" });
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Clinton, CT");
    towns = [cand("Clinton, IA", 1), cand("Clinton, CT")];
    m.reresolve("atlas-2006");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Clinton, CT");
  });

  test("a picked place is found again by its label", () => {
    const towns = [cand("Middletown, CT"), cand("Middletown, NY", 1)];
    // Like the index: the name search does not take "Name, ST".
    const m = createStops({
      lookup: (q) => towns.filter((t) => t.label.startsWith(q) && !q.includes(",")),
    });
    const [id] = ids(m);
    m.choose(
      requiredFixtureValue(id, "expected id"),
      requiredFixtureValue(towns[0], "expected towns[0]"),
    );
    m.reresolve("atlas-1992");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Middletown, CT");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").missingOn,
    ).toBeUndefined();
  });

  test("a pin named like an address is the pin", () => {
    const a = answers();
    const pin = cand("42 Elm St");
    const m = createStops({ lookup: () => [pin], lookupAddress: a.lookupAddress });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "42 Elm St" });
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("42 Elm St");
    expect(a.calls).toHaveLength(0);
    m.reresolve("base");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("42 Elm St");
    expect(a.calls).toHaveLength(0);
  });

  test("the place a row had is found among many of the same name", () => {
    const many = Array.from({ length: 12 }, (_, i) => cand(`Springfield, S${String(i)}`, i));
    const m = createStops({ lookup: () => many });
    const [id] = ids(m);
    m.choose(
      requiredFixtureValue(id, "expected id"),
      requiredFixtureValue(many[10], "expected many[10]"),
    );
    m.reresolve("atlas-2006");
    const s = requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]");
    expect(s.resolved?.label).toBe("Springfield, S10");
    expect(s.missingOn).toBeUndefined();
    // Typed afresh, the row lists at most ROW_CHOICES of them.
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "Springfield" });
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").candidates,
    ).toHaveLength(ROW_CHOICES);
  });

  test("a row waiting for an index that cannot be built settles as not found", () => {
    let asked = 0;
    const m = createStops({ lookup: () => null, onIndexNeeded: () => asked++ });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "Haddam" });
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").pending).toBe(true);
    expect(asked).toBe(1);
    expect(m.waitingForIndex()).toBe(true);
    m.indexUnavailable();
    const s = requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]");
    expect(s.pending).toBeUndefined();
    expect(s.resolved).toBeNull();
    expect(s.candidates).toEqual([]);
    expect(s.source).toEqual({ kind: "place", query: "Haddam" });
    expect(m.waitingForIndex()).toBe(false);
  });

  test("the index landing re-runs only the rows waiting for it", () => {
    const a = answers();
    let ready = false;
    const m = createStops({
      lookup: () => (ready ? [cand("Haddam, CT")] : null),
      lookupAddress: a.lookupAddress,
    });
    const [first, second] = ids(m);
    m.setSource(requiredFixtureValue(first, "expected first"), { kind: "place", query: "Haddam" });
    m.setSource(requiredFixtureValue(second, "expected second"), { kind: "place", query: ADDR });
    expect(a.calls).toHaveLength(1);
    ready = true;
    m.indexLanded("atlas-1992");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Haddam, CT");
    // The address row is not looked up a second time.
    expect(a.calls).toHaveLength(1);
    expect(requiredFixtureValue(m.stops.get()[1], "expected m.stops.get()[1]").pending).toBe(true);
  });

  test("an approximate address keeps approx. in its label, and is found again", async () => {
    const a = answers();
    const m = createStops({ lookup: () => [], lookupAddress: a.lookupAddress });
    const [id] = ids(m);
    const approx = { ...cow, detail: "Clinton, CT 06413 · approx." };
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: ADDR });
    requiredFixtureValue(a.calls[0], "expected a.calls[0]").answer({
      kind: "hits",
      hits: [approx, { ...approx, id: "addr:2:R:199" }],
    });
    await settled();
    const c = requiredFixtureValue(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").candidates[0],
      'expected requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").ca',
    );
    expect(c.label).toBe("199 Cow Hill Rd, Clinton, CT (approx.)");
    m.choose(requiredFixtureValue(id, "expected id"), c);
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("199 Cow Hill Rd, Clinton, CT (approx.)");
    m.reresolve("atlas-2006");
    // The worker is asked without the suffix; the row finds its place again.
    expect(requiredFixtureValue(a.calls[1], "expected a.calls[1]").query).toBe(
      "199 Cow Hill Rd, Clinton, CT",
    );
    requiredFixtureValue(a.calls[1], "expected a.calls[1]").answer({
      kind: "hits",
      hits: [approx, { ...approx, id: "addr:2:R:199" }],
    });
    await settled();
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("199 Cow Hill Rd, Clinton, CT (approx.)");
  });

  test("a place waits while the edition's index is on its way", () => {
    let ready = false;
    const m = createStops({ lookup: () => (ready ? [cand("Haddam, CT")] : null) });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "expected id"), { kind: "place", query: "Haddam" });
    expect(requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").pending).toBe(true);
    ready = true;
    m.indexLanded("atlas-1992");
    expect(
      requiredFixtureValue(m.stops.get()[0], "expected m.stops.get()[0]").resolved?.label,
    ).toBe("Haddam, CT");
  });

  test("an address edit is reported once its lookup settles", async () => {
    const a = answers();
    const m = createStops({ lookup: () => [], lookupAddress: a.lookupAddress });
    const labels: string[] = [];
    const snaps: (TripStop[] | null)[] = [];
    m.onEdit((l) => {
      labels.push(l);
      snaps.push(m.snapshot());
    });
    const [id] = ids(m);
    m.setSource(requiredFixtureValue(id, "id"), { kind: "place", query: ADDR });
    expect(labels).toEqual([]);
    expect(m.pendingEdits()).toBe(true);
    requiredFixtureValue(a.calls[0], "a.calls[0]").answer({ kind: "hits", hits: [cow] });
    await settled();
    expect(labels).toEqual(["Change Stop A"]);
    expect(m.pendingEdits()).toBe(false);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(snaps[0], "snaps[0]")[0],
        'requiredFixtureValue(snaps[0], "snaps[0]")[0]',
      ).resolved?.label,
    ).toBe("199 Cow Hill Rd, Clinton, CT");
  });

  test("another edit, or flushPending, reports a waiting edit first, unresolved", async () => {
    const a = answers();
    const m = createStops({ lookup: () => [], lookupAddress: a.lookupAddress });
    const labels: string[] = [];
    const snaps: TripStop[][] = [];
    m.onEdit((l) => {
      labels.push(l);
      snaps.push(m.snapshot());
    });
    const [first, second] = ids(m);
    m.setSource(requiredFixtureValue(first, "first"), { kind: "place", query: ADDR });
    m.setRoundTrip(true);
    expect(labels).toEqual(["Change Stop A", "Round Trip"]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(snaps[0], "snaps[0]")[0],
        'requiredFixtureValue(snaps[0], "snaps[0]")[0]',
      ).resolved,
    ).toBeNull();
    // The answer arriving later reports nothing more.
    requiredFixtureValue(a.calls[0], "a.calls[0]").answer({ kind: "hits", hits: [cow] });
    await settled();
    expect(labels.length).toBe(2);
    m.setSource(requiredFixtureValue(second, "second"), {
      kind: "place",
      query: "9 Cow Hill Rd, Clinton, CT",
    });
    m.flushPending();
    expect(labels).toEqual(["Change Stop A", "Round Trip", "Change Stop B"]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(snaps[2], "snaps[2]")[1],
        'requiredFixtureValue(snaps[2], "snaps[2]")[1]',
      ).resolved,
    ).toBeNull();
    requiredFixtureValue(a.calls[1], "a.calls[1]").answer({ kind: "hits", hits: [cow] });
    await settled();
    expect(labels.length).toBe(3);
  });

  test("a place typed while the index loads is reported when it lands", () => {
    let ready = false;
    const m = createStops({ lookup: () => (ready ? [cand("Denver, CO")] : null) });
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    m.add(undefined, { kind: "place", query: "Denver" });
    expect(labels).toEqual([]);
    ready = true;
    m.indexLanded("base");
    expect(labels).toEqual(["Add Stop"]);
    expect(requiredFixtureValue(m.snapshot()[1], "m.snapshot()[1]").resolved?.label).toBe(
      "Denver, CO",
    );
  });
});

describe("trip settings persistence", () => {
  const mem = (v: unknown) => {
    let cur = v as never;
    return { get: () => cur, set: (x: never) => void (cur = x) };
  };
  test("defaults when nothing stored, round trip, per-field validation", () => {
    expect(loadTrip(mem(null))).toEqual(DEFAULT_TRIP);
    const s = mem(null);
    const t = { departHour: 6, departMinute: 30, mpg: 30, fuelPrice: 3.1, hoursPerDay: 10 };
    saveTrip(s, t);
    expect(loadTrip(s)).toEqual(t);
    expect(
      loadTrip(mem({ ...t, mpg: 0, fuelPrice: 99, hoursPerDay: "x", departHour: 24 })),
    ).toEqual({
      ...DEFAULT_TRIP,
      departMinute: 30,
    });
    expect(loadTrip(mem("junk"))).toEqual(DEFAULT_TRIP);
  });
});
