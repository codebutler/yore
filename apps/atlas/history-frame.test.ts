import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { historyFrame, type HistoryFrameInput } from "./history-frame.ts";
import type { HistoryView } from "./history-source.ts";
import { openHistoryDrawer } from "./history-worker.ts";
import {
  HISTORY_LAYERS,
  historyPlan,
  historyState,
  type HistoryLayer,
  type HistoryLines,
} from "./history/format.ts";
import { atIndex, must } from "./must.ts";

function batch(layer: HistoryLayer, from: number, until = 0, building = 0): HistoryLines {
  return {
    layer,
    coords: Int32Array.from([-72_600_000, 41_500_000, -72_500_000, 41_600_000]),
    starts: Uint32Array.from([0, 2]),
    from: Int16Array.from([from]),
    until: Int16Array.from([until]),
    building: Int16Array.from([building]),
  };
}

const ALL = new Set<HistoryLayer | "places">([...HISTORY_LAYERS, "places"]);
const view = (lines: HistoryLines[], places = [{ lon: -72.6, lat: 41.5, name: "Old Town" }]) =>
  ({ lines, places }) satisfies HistoryView;

const input = (over: Partial<HistoryFrameInput>): HistoryFrameInput => ({
  view: view([]),
  year: 1850,
  on: ALL,
  project: (lon, lat) => [lon * 10, -lat * 10],
  z: 8,
  ...over,
});

describe("historyFrame", () => {
  test("no year (a modern map) or no view draws nothing", () => {
    for (const f of [
      historyFrame(input({ year: null, view: view([batch("rail", 1840), batch("county", 1800)]) })),
      historyFrame(input({ view: null })),
    ]) {
      expect(f.under).toEqual([]);
      expect(f.over).toEqual([]);
      expect(f.dots).toEqual([]);
      expect(f.labels).toEqual([]);
      expect(f.hideBaseCounties).toBe(false);
    }
  });

  test("a railroad in 1850 is one under step in the rail ink", () => {
    const f = historyFrame(input({ view: view([batch("rail", 1840)]) }));
    expect(f.under.length).toBe(1);
    const step = must(f.under[0]);
    expect(step.op === "line" && step.ink).toBe("rail");
    expect(step.op === "line" && step.width).toBe(1.2);
    expect(f.over).toEqual([]);
  });

  test("under keeps rail, canal, steamboat, county order", () => {
    const f = historyFrame(
      input({
        view: view([
          batch("county", 1800),
          batch("steamboat", 1820),
          batch("canal", 1830),
          batch("rail", 1840),
        ]),
      }),
    );
    expect(f.under.map((s) => (s.op === "line" ? s.ink : s.op))).toEqual([
      "rail",
      "canal",
      "steamboat",
      "historyCounty",
    ]);
    const canal = must(f.under[1]);
    expect(canal.op === "line" && canal.dash).toEqual([4, 3]);
  });

  test("historic counties hide the base map's county lines only while they draw", () => {
    const v = view([batch("county", 1800)]);
    expect(historyFrame(input({ view: v })).hideBaseCounties).toBe(true);
    const off = new Set(ALL);
    off.delete("county");
    expect(historyFrame(input({ view: v, on: off })).hideBaseCounties).toBe(false);
    // A county version not yet in force draws nothing, and hides nothing.
    expect(historyFrame(input({ view: v, year: 1790 })).hideBaseCounties).toBe(false);
  });

  test("an Interstate under construction in 1962 is a dashed over step", () => {
    const f = historyFrame(input({ year: 1962, view: view([batch("interstate", 1965, 0, 1961)]) }));
    expect(f.under).toEqual([]);
    expect(f.over.length).toBe(1);
    const step = must(f.over[0]);
    expect(step.op === "line" && step.ink).toBe("interstateHistory");
    expect(step.op === "line" && step.dash).toEqual([6, 4]);
  });

  test("Interstates open, then building", () => {
    const f = historyFrame(
      input({
        year: 1962,
        view: view([batch("interstate", 1965, 0, 1961), batch("interstate", 1958)]),
      }),
    );
    expect(f.over.map((s) => (s.op === "line" ? (s.dash ?? "solid") : s.op))).toEqual([
      "solid",
      [6, 4],
    ]);
  });

  test("former places: no dots at z8, dots at z9, labels from z11", () => {
    const v = view([]);
    const z8 = historyFrame(input({ view: v, z: 8 }));
    expect(z8.dots).toEqual([]);
    const z9 = historyFrame(input({ view: v, z: 9 }));
    expect(z9.dots.length).toBe(1);
    expect(z9.labels).toEqual([]);
    const z11 = historyFrame(input({ view: v, z: 11 }));
    expect(z11.labels).toEqual([{ x: -726, y: -415, name: "Old Town" }]);
    const off = new Set(ALL);
    off.delete("places");
    expect(historyFrame(input({ view: v, z: 11, on: off })).dots).toEqual([]);
  });

  test("a layer below its zoom draws nothing at once, even while the view still holds it", () => {
    const v = view([batch("county", 1800), batch("rail", 1840), batch("interstate", 1960)]);
    // z4: counties start at z5 (HISTORY_MINZOOM); rail and Interstates draw.
    const f = historyFrame(input({ view: v, z: 4, year: 1970 }));
    expect(f.under.map((s) => (s.op === "line" ? s.ink : s.op))).toEqual(["rail"]);
    expect(f.hideBaseCounties).toBe(false);
    expect(f.over.length).toBe(1);
    // z2: nothing at all.
    const z2 = historyFrame(input({ view: v, z: 2, year: 1970 }));
    expect([...z2.under, ...z2.over]).toEqual([]);
  });

  test("a layer turned off draws nothing even while the view still holds it", () => {
    const on = new Set<HistoryLayer | "places">(["canal"]);
    const f = historyFrame(input({ view: view([batch("rail", 1840)]), on }));
    expect(f.under).toEqual([]);
    expect(f.counts).toEqual({ linesIn: 1, linesDrawn: 0 });
  });
});

describe("historyFrame filters and projects in one walk", () => {
  /**
   * The year filter as the map applied it before historyFrame (the oracle):
   * per batch, the point ranges of its open lines, then of its building ones.
   */
  function linesForYear(v: HistoryView, year: number) {
    const out: {
      layer: HistoryLayer;
      state: "open" | "building";
      b: HistoryLines;
      ranges: [number, number][];
    }[] = [];
    for (const b of v.lines)
      for (const state of ["open", "building"] as const) {
        const ranges: [number, number][] = [];
        for (let k = 0; k + 1 < b.starts.length; k++)
          if (
            historyState(atIndex(b.from, k), atIndex(b.until, k), atIndex(b.building, k), year) ===
            state
          )
            ranges.push([atIndex(b.starts, k), atIndex(b.starts, k + 1)]);
        if (ranges.length) out.push({ layer: b.layer, state, b, ranges });
      }
    return out;
  }
  // The path it replaced: that filter, then each kept line projected
  // (building Interstates into the dashed step).
  function reference(i: HistoryFrameInput & { view: HistoryView; year: number }) {
    const shown = new Set<HistoryLayer>(historyPlan(i.z, i.on).layers);
    const out: Record<string, number[][]> = {};
    for (const { layer, state, b, ranges } of linesForYear(i.view, i.year)) {
      if (!shown.has(layer)) continue;
      const key = layer === "interstate" && state === "building" ? "building" : layer;
      const into = (out[key] ??= []);
      for (const [a, z] of ranges) {
        if (z - a < 2) continue;
        const line: number[] = [];
        for (let p = a; p < z; p++) {
          const [x, y] = i.project(
            atIndex(b.coords, 2 * p) / 1e6,
            atIndex(b.coords, 2 * p + 1) / 1e6,
          );
          line.push(x, y);
        }
        into.push(line);
      }
    }
    return out;
  }
  const inkKey: Record<string, string> = {
    rail: "rail",
    canal: "canal",
    steamboat: "steamboat",
    historyCounty: "county",
  };
  function drawn(f: ReturnType<typeof historyFrame>): Record<string, number[][]> {
    const out: Record<string, number[][]> = {};
    for (const s of f.under) if (s.op === "line") out[must(inkKey[s.ink])] = s.lines;
    for (const s of f.over) if (s.op === "line") out[s.dash ? "building" : "interstate"] = s.lines;
    return out;
  }

  test("the same lines, in the same order, as the year filter then project, every year 1790–1993 of the CT disc", async () => {
    const { isoReader } = await import("../../scripts/atlas/tiger/iso-files.ts");
    const file = await isoReader(
      new Uint8Array(readFileSync("test-fixtures/atlas-history-ct.iso")),
    );
    const blob = (path: string) => new Blob([file(path).slice()]);
    const drawer = await openHistoryDrawer({
      history: blob("/history.bin"),
      places: blob("/history/places.json.gz"),
    });
    const box = [-74, 40.9, -71.7, 42.1] as const;
    const project = (lon: number, lat: number): [number, number] => [lon * 100, -lat * 100];
    for (const z of [7, 9]) {
      const plan = historyPlan(z, ALL);
      const a = must(await drawer.view(box, z, plan.layers, plan.placeDots));
      const v: HistoryView = { lines: a.lines, places: a.places };
      // The view holds the boundaries Review Focus 2 names: a canal's
      // closing year, an Interstate's opening year, and a segment that was
      // being built before it opened.
      const canal = must(a.lines.find((b) => b.layer === "canal"));
      const closing = [...canal.until].filter((u) => u !== 0);
      expect(closing.length).toBeGreaterThan(0);
      const ist = must(a.lines.find((b) => b.layer === "interstate"));
      const builtFirst = [...ist.building].filter((y, k) => y !== 0 && y < atIndex(ist.from, k));
      expect(builtFirst.length).toBeGreaterThan(0);
      const years = new Set<number>();
      for (let y = 1790; y <= 1993; y++) years.add(y);
      for (const y of [...closing, ...ist.from, ...builtFirst]) expect(years.has(y)).toBe(true);
      for (const year of years) {
        const i = { view: v, year, on: ALL, project, z };
        const f = historyFrame(i);
        const want = reference(i);
        expect(drawn(f)).toEqual(want);
        const kept = linesForYear(v, year)
          .filter((b) => plan.layers.includes(b.layer))
          .reduce((s, b) => s + b.ranges.length, 0);
        expect(f.counts.linesDrawn).toBe(kept);
      }
    }
  }, 30000);
});

test("high-speed rail and station dots follow the same service interval at different zooms", () => {
  const lines = view([batch("shinkansen", 1964, 1970), batch("station", 1964, 1970)], []);
  const at = (year: number, z: number) => historyFrame(input({ view: lines, year, z }));
  expect(at(1960, 9).counts.linesDrawn).toBe(0);
  expect(at(1965, 7).over).toHaveLength(1);
  expect(at(1965, 7).dots).toEqual([]);
  expect(at(1965, 9).dots).toHaveLength(1);
  expect(at(1970, 9).counts.linesDrawn).toBe(0);
});
