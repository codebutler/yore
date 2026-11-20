import { describe, expect, test } from "bun:test";
import { historyFrame, type HistoryFrameInput } from "./history-frame.ts";
import type { HistoryView } from "./history-source.ts";
import { HISTORY_LAYERS, type HistoryLayer, type HistoryLines } from "./history/format.ts";
import { must } from "./must.ts";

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
