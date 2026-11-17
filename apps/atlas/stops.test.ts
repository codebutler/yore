import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { type Candidate, createStops, loadTrip, optimizeOrder, saveTrip } from "./stops.ts";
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
    m.roundTrip.set(true);
    expect(m.points.get().map((p) => p.label)).toEqual(["A", "B", "A"]);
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
