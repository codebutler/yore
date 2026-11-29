import { describe, expect, test } from "bun:test";
import { atIndex, must } from "./must.ts";
import { openHistorySource, type HistoryView } from "./history-source.ts";
import { historyFrame } from "./history-frame.ts";
import { MAX_RESPAWNS, type StreetWorkerLike } from "./street-source.ts";
import { HISTORY_LAYERS, type HistoryLayer, type HistoryLines } from "./history/format.ts";
import { dropSubPixel, joinLines, openHistoryDrawer, simplifyLines } from "./history-worker.ts";

interface Posted {
  type: string;
  seq?: number;
  box?: number[];
  z?: number;
  layers?: HistoryLayer[];
  places?: boolean;
}

class FakeWorker implements StreetWorkerLike {
  posted: Posted[] = [];
  terminated = false;
  #msg: ((e: { data: unknown }) => void) | null = null;
  #err: ((e: unknown) => void) | null = null;
  set onmessage(fn: ((e: { data: unknown }) => void) | null) {
    this.#msg = fn;
  }
  set onerror(fn: ((e: unknown) => void) | null) {
    this.#err = fn;
  }
  postMessage(m: unknown): void {
    const msg = m as Posted;
    this.posted.push(msg);
    if (msg.type === "open") this.emit({ type: "ready" });
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(data: unknown): void {
    this.#msg?.({ data });
  }
  die(): void {
    this.#err?.("boom");
  }
  views() {
    return this.posted.filter((m) => m.type === "view");
  }
}

const files = { history: new Blob([]), places: new Blob([]) };

function fleet() {
  const workers: FakeWorker[] = [];
  const spawn = () => {
    const w = new FakeWorker();
    workers.push(w);
    return w;
  };
  const warnings: string[] = [];
  const options = { warn: (...a: unknown[]) => warnings.push(a.map(String).join(" ")) };
  return { workers, spawn, warnings, options };
}

const screen =
  (lon0: number, lat0: number, deg: number) =>
  (sx: number, sy: number): [number, number] => [lon0 + sx * deg, lat0 - sy * deg];

/** One layer's batch: each line two points, with its years (null = none). */
function batch(
  layer: HistoryLayer,
  years: [number | null, number | null, number | null][],
): HistoryLines {
  const n = years.length;
  const coords = new Int32Array(4 * n);
  for (let i = 0; i < n; i++)
    coords.set([-72_000_000 - i, 41_000_000, -72_100_000 - i, 41_100_000], 4 * i);
  const starts = Uint32Array.from({ length: n + 1 }, (_, i) => 2 * i);
  const y = (k: 0 | 1 | 2) => Int16Array.from(years, (t) => t[k] ?? 0);
  return { layer, coords, starts, from: y(0), until: y(1), building: y(2) };
}

const answer = (seq: number, lines: HistoryLines[]) => ({ type: "lines", seq, lines, places: [] });

describe("HistorySource", () => {
  test("a year change posts nothing", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    const v = must(w.views()[0]);
    w.emit(answer(must(v.seq), [batch("rail", [[1840, null, null]])]));
    const posted = w.posted.length;
    const on = new Set<HistoryLayer | "places">(HISTORY_LAYERS);
    const project = (lon: number, lat: number): [number, number] => [lon, lat];
    for (const year of [1850, 1851])
      expect(historyFrame({ view: src.view, year, on, project, z: 9 }).counts.linesDrawn).toBe(1);
    expect(w.posted.length).toBe(posted);
  });

  test("a stale answer and one after dispose are dropped", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    src.refresh(800, 600, screen(-71, 42, 0.002));
    const [v1, v2] = w.views();
    w.emit(answer(must(v1?.seq), [batch("rail", [[1840, null, null]])]));
    expect(loads).toBe(0);
    expect(src.view.lines).toEqual([]);
    w.emit(answer(must(v2?.seq), [batch("canal", [[1830, null, null]])]));
    expect(loads).toBe(1);
    expect(atIndex(src.view.lines, 0).layer).toBe("canal");
    const sig = src.signature;
    src.refresh(800, 600, screen(-69, 42, 0.002));
    src.dispose();
    expect(w.terminated).toBe(true);
    w.emit(answer(must(w.views()[2]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(loads).toBe(1);
    expect(src.signature).toBe(sig);
  });

  test("a dead worker's late answer never lands in its replacement's view", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    const w0 = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    w0.die();
    const w1 = atIndex(f.workers, 1);
    const v1 = must(w1.views()[0]);
    w0.emit(answer(must(v1.seq), [batch("rail", [[1840, null, null]])]));
    expect(src.view.lines).toEqual([]);
    w1.emit(answer(must(v1.seq), [batch("canal", [[1830, null, null]])]));
    expect(atIndex(src.view.lines, 0).layer).toBe("canal");
  });

  test("an answer is held while the shown one covers the screen", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002), 0.5);
    w.emit(answer(must(w.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(loads).toBe(1);
    // A small pan inside the margin, past a granule: a new view, held.
    src.refresh(800, 600, screen(-72.75, 42, 0.002), 0.5);
    const v2 = must(w.views()[1]);
    w.emit(answer(must(v2.seq), [batch("canal", [[1830, null, null]])]));
    expect(loads).toBe(1);
    expect(atIndex(src.view.lines, 0).layer).toBe("rail");
    expect(src.adoptHeld()).toBe(true);
    expect(atIndex(src.view.lines, 0).layer).toBe("canal");
  });

  test("a layer turned on is not held behind an answer without it", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.setLayers(new Set(["rail"]));
    src.refresh(800, 600, screen(-73, 42, 0.002), 0.5);
    w.emit(answer(must(w.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    src.setLayers(new Set(["rail", "canal"]));
    const v = must(w.views()[1]);
    expect(v.layers).toEqual(["rail", "canal"]);
    w.emit(
      answer(must(v.seq), [
        batch("rail", [[1840, null, null]]),
        batch("canal", [[1830, null, null]]),
      ]),
    );
    expect(loads).toBe(2);
    expect(src.view.lines.length).toBe(2);
  });

  test("setLayers with every layer off posts no layers and gets no lines", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    w.emit(answer(must(w.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(src.view.lines.length).toBe(1);
    src.setLayers(new Set());
    const v = must(w.views()[1]);
    expect(v.layers).toEqual([]);
    expect(v.places).toBe(false);
    expect(src.view.lines).toEqual([]);
    w.emit(answer(must(v.seq), []));
    expect(src.view.lines).toEqual([]);
  });

  test("an empty ask goes idle: pans change no signature, fire no onLoad, post nothing", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    w.emit(answer(must(w.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(loads).toBe(1);
    // Off a year's map: one change (the lines go), one post (in-flight views abandoned).
    src.setLayers(new Set());
    const sig = src.signature;
    const posted = w.posted.length;
    expect(src.view.lines).toEqual([]);
    // Its answer is not adopted.
    w.emit(answer(must(w.views().at(-1)?.seq), []));
    expect(src.signature).toBe(sig);
    expect(loads).toBe(1);
    for (let i = 1; i <= 6; i++) src.refresh(800, 600, screen(-73 + i * 0.3, 42, 0.002));
    expect(w.posted.length).toBe(posted);
    // Layers back on: the last screen is asked again (one post).
    src.setLayers(new Set(HISTORY_LAYERS));
    expect(w.posted.length).toBe(posted + 1);
    expect(must(w.views().at(-1)).layers).toEqual([...HISTORY_LAYERS]);
    // Zoomed out below every layer's zoom (about z2): idle again, told once,
    // then pans post nothing.
    src.refresh(800, 600, screen(-125, 50, 0.6));
    src.refresh(800, 600, screen(-120, 50, 0.6));
    src.refresh(800, 600, screen(-115, 50, 0.6));
    expect(w.posted.length).toBe(posted + 2);
    expect(src.signature).toBe(sig);
    expect(loads).toBe(1);
  });

  test("a source that starts idle posts once and then nothing", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    src.setLayers(new Set());
    const sig = src.signature;
    for (let i = 0; i < 5; i++) src.refresh(800, 600, screen(-73 + i * 0.3, 42, 0.002));
    expect(atIndex(f.workers, 0).views().length).toBe(1);
    expect(src.signature).toBe(sig);
  });

  test("alive is false once stopped or disposed", async () => {
    const f = fleet();
    const a = await openHistorySource(files, f.spawn, f.options);
    expect(a.alive).toBe(true);
    a.dispose();
    expect(a.alive).toBe(false);
    const b = await openHistorySource(files, f.spawn, f.options);
    b.refresh(800, 600, screen(-73, 42, 0.002));
    for (let i = 1; i <= 1 + MAX_RESPAWNS; i++) atIndex(f.workers, i).die();
    expect(b.alive).toBe(false);
  });

  test("the layers posted follow the zoom (historyPlan)", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    // About z3: only Interstates draw.
    src.refresh(800, 600, screen(-125, 50, 0.2));
    expect(must(w.views()[0]).layers).toEqual(["interstate"]);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    expect(must(w.views()[1]).layers).toEqual([...HISTORY_LAYERS]);
  });

  test("respawns MAX_RESPAWNS times, then stops with the view empty and one warning", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    src.refresh(800, 600, screen(-73, 42, 0.002));
    const w0 = atIndex(f.workers, 0);
    w0.emit(answer(must(w0.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(src.view.lines.length).toBe(1);
    // Each worker throws on the view it is asked.
    for (let i = 0; i <= MAX_RESPAWNS; i++) atIndex(f.workers, i).die();
    expect(f.workers.length).toBe(1 + MAX_RESPAWNS);
    expect(f.workers.every((w) => w.terminated)).toBe(true);
    expect(src.view.lines).toEqual([]);
    expect(src.view.places).toEqual([]);
    expect(f.warnings.length).toBe(1);
    expect(loads).toBe(2);
    // Stopped for good: a changed view spawns and posts nothing.
    src.refresh(800, 600, screen(-60, 42, 0.002));
    src.setLayers(new Set(["rail"]));
    expect(f.workers.length).toBe(1 + MAX_RESPAWNS);
  });

  test("a failed open rejects", async () => {
    const spawn = () => {
      const w = new FakeWorker();
      w.postMessage = (m: unknown) => {
        if ((m as Posted).type === "open") w.emit({ type: "error", seq: -1, message: "bad disc" });
      };
      return w;
    };
    const err = await openHistorySource(files, spawn).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(err)).toContain("bad disc");
  });
});

describe("history worker", () => {
  /** Each line's segments, keyed by its years, as unordered point pairs, counted. */
  function segments(b: HistoryLines): Map<string, number> {
    const out = new Map<string, number>();
    for (let i = 0; i + 1 < b.starts.length; i++) {
      const yrs = `${String(b.from[i])},${String(b.until[i])},${String(b.building[i])}`;
      for (let p = atIndex(b.starts, i) + 1; p < atIndex(b.starts, i + 1); p++) {
        const a = `${String(b.coords[2 * p - 2])},${String(b.coords[2 * p - 1])}`;
        const c = `${String(b.coords[2 * p])},${String(b.coords[2 * p + 1])}`;
        const k = `${yrs}:${a < c ? `${a}-${c}` : `${c}-${a}`}`;
        out.set(k, (out.get(k) ?? 0) + 1);
      }
    }
    return out;
  }
  const lines = (rows: [number, number[]][]): HistoryLines => {
    const coords: number[] = [];
    const starts: number[] = [];
    for (const [, pts] of rows) {
      starts.push(coords.length / 2);
      coords.push(...pts);
    }
    starts.push(coords.length / 2);
    return {
      layer: "rail",
      coords: Int32Array.from(coords),
      starts: Uint32Array.from(starts),
      from: Int16Array.from(rows.map(([y]) => y)),
      until: Int16Array.from(rows.map(() => 0)),
      building: Int16Array.from(rows.map(() => 0)),
    };
  };

  test("joinLines draws lines that meet end to end with the same years as one", () => {
    // A fork of three 1850 lines at (5, 5), a 1860 line on from there, and a
    // reversed 1850 line continuing one branch.
    const b = lines([
      [1850, [0, 0, 5, 5]],
      [1850, [5, 5, 10, 5]],
      [1850, [5, 5, 5, 10]],
      [1860, [5, 5, 9, 9]],
      [1850, [20, 5, 10, 5]],
    ]);
    const j = joinLines(b);
    expect(segments(j)).toEqual(segments(b));
    expect(j.starts.length - 1).toBe(3);
    expect(Array.from(j.from).sort((x, y) => x - y)).toEqual([1850, 1850, 1860]);
  });

  test("dropSubPixel leaves out only lines inside one pixel, keeping the others' years and boxes", () => {
    const b = lines([
      [1850, [0, 0, 3, 2]],
      [1860, [0, 0, 30, 0]],
      [1870, [0, 0, 0, 5, 2, 9]],
    ]);
    const boxes = Int32Array.from([0, 0, 3, 2, 0, 0, 30, 0, 0, 0, 2, 9]);
    const d = dropSubPixel(b, boxes, 10, 8);
    expect(Array.from(d.from)).toEqual([1860, 1870]);
    expect(Array.from(d.starts)).toEqual([0, 2, 5]);
    expect(Array.from(d.coords)).toEqual([0, 0, 30, 0, 0, 0, 0, 5, 2, 9]);
    expect(Array.from(d.boxes)).toEqual([0, 0, 30, 0, 0, 0, 2, 9]);
  });

  test("joinLines keeps every segment of the CT disc's lines, with its years", async () => {
    const { readFileSync } = await import("node:fs");
    const { isoReader } = await import("../../scripts/atlas/tiger/iso-files.ts");
    const { openHistory } = await import("./history/format.ts");
    const { readBox } = await import("./history/read-box.testing.ts");
    const file = await isoReader(
      new Uint8Array(readFileSync("test-fixtures/atlas-history-ct.iso")),
    );
    const reader = await openHistory(new Blob([file("/history.bin").slice()]));
    let before = 0;
    let after = 0;
    for (const level of [0, 1, 2] as const)
      for (const b of await readBox(reader, [-74e6, 40e6, -71e6, 43e6], level, HISTORY_LAYERS)) {
        const j = joinLines(b);
        expect(segments(j)).toEqual(segments(b));
        before += b.starts.length - 1;
        after += j.starts.length - 1;
      }
    expect(after).toBeLessThan(before);
  });

  test("simplifyLines keeps each line's ends and years", () => {
    const coords = Int32Array.from([0, 0, 1, 1, 2, 0, 3, 1, 100, 0]);
    const b: HistoryLines = {
      layer: "rail",
      coords,
      starts: Uint32Array.from([0, 5]),
      from: Int16Array.from([1840]),
      until: Int16Array.from([0]),
      building: Int16Array.from([0]),
    };
    const s = simplifyLines(b, 10);
    expect(Array.from(s.coords)).toEqual([0, 0, 100, 0]);
    expect(Array.from(s.starts)).toEqual([0, 2]);
    expect(s.from).toBe(b.from);
  });

  test("the CT fixture disc answers a Middletown view with dated lines and places", async () => {
    const { readFileSync } = await import("node:fs");
    const { isoReader } = await import("../../scripts/atlas/tiger/iso-files.ts");
    const file = await isoReader(
      new Uint8Array(readFileSync("test-fixtures/atlas-history-ct.iso")),
    );
    const blob = (path: string) => new Blob([file(path).slice()]);
    const drawer = await openHistoryDrawer({
      history: blob("/history.bin"),
      places: blob("/history/places.json.gz"),
    });
    const box = [-73.75, 40.95, -71.75, 42.1] as const;
    const a = must(await drawer.view(box, 9, [...HISTORY_LAYERS], true));
    const layers = a.lines.map((b) => b.layer);
    expect(layers).toContain("rail");
    expect(layers).toContain("canal");
    expect(layers).toContain("county");
    for (const b of a.lines) {
      expect(b.starts.length - 1).toBe(b.from.length);
      expect(atIndex(b.starts, b.starts.length - 1) * 2).toBe(b.coords.length);
    }
    expect(a.places.length).toBeGreaterThan(0);
    // Rail drawn in 1850 differs from rail drawn in 1900.
    const v: HistoryView = { lines: a.lines, places: a.places };
    const rail = new Set<HistoryLayer | "places">(["rail"]);
    const count = (year: number) =>
      historyFrame({ view: v, year, on: rail, project: (x, y) => [x, y], z: 9 }).counts.linesDrawn;
    expect(count(1850)).toBeLessThan(count(1900));
    // A superseded view is abandoned unanswered.
    expect(await drawer.view(box, 9, ["rail"], false, () => false)).toBeNull();
    // No layers, no places: nothing.
    const none = must(await drawer.view(box, 9, [], false));
    expect(none.lines).toEqual([]);
    expect(none.places).toEqual([]);
  });
});

describe("HistorySource as an overlay", () => {
  test("`history` is the live view (map-canvas.ts reads it at each draw)", async () => {
    const f = fleet();
    const src = await openHistorySource(files, f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    expect(src.history).toBe(src.view);
    src.refresh(800, 600, screen(-73, 42, 0.002));
    w.emit(answer(must(w.views()[0]?.seq), [batch("rail", [[1840, null, null]])]));
    expect(src.history.lines.length).toBe(1);
  });
});

describe("history worker's (cell, zoom) cache", () => {
  async function ctDrawer(opts?: { cacheCells?: number; cacheBytes?: number }) {
    const { readFileSync } = await import("node:fs");
    const { isoReader } = await import("../../scripts/atlas/tiger/iso-files.ts");
    const file = await isoReader(
      new Uint8Array(readFileSync("test-fixtures/atlas-history-ct.iso")),
    );
    const blob = (path: string) => new Blob([file(path).slice()]);
    return openHistoryDrawer(
      { history: blob("/history.bin"), places: blob("/history/places.json.gz") },
      undefined,
      opts,
    );
  }
  const box = [-73.75, 40.95, -71.75, 42.1] as const;

  test("a view at the same zoom simplifies nothing again; another zoom does", async () => {
    const d = await ctDrawer();
    const a = must(await d.view(box, 9, [...HISTORY_LAYERS], false));
    const first = d.simplifiedCells();
    expect(first).toBeGreaterThan(0);
    expect(a.stats.simplified).toBe(first);
    // A pan inside the same cells, a subset of layers: all from the cache.
    const b = must(await d.view([-73.5, 41, -72, 42] as const, 9, ["rail"], false));
    expect(b.stats.simplified).toBe(0);
    expect(b.lines.map((x) => x.layer)).toEqual(["rail"]);
    const c = must(await d.view(box, 10, ["rail"], false));
    expect(c.stats.simplified).toBeGreaterThan(0);
  });

  test("the cache is bounded by count", async () => {
    const d = await ctDrawer({ cacheCells: 1 });
    await d.view(box, 9, [...HISTORY_LAYERS], false);
    const n = d.simplifiedCells();
    await d.view(box, 9, [...HISTORY_LAYERS], false);
    // Only one entry was kept: the second view simplifies all but (at most) it again.
    expect(d.simplifiedCells() - n).toBeGreaterThanOrEqual(n - 1);
  });

  test("the same view's lines with and without the cache are identical", async () => {
    const warm = await ctDrawer();
    await warm.view(box, 9, [...HISTORY_LAYERS], false);
    const again = must(await warm.view(box, 9, [...HISTORY_LAYERS], false));
    const cold = must(await (await ctDrawer()).view(box, 9, [...HISTORY_LAYERS], false));
    expect(again.lines.map((b) => [b.layer, Array.from(b.coords)])).toEqual(
      cold.lines.map((b) => [b.layer, Array.from(b.coords)]),
    );
  });
});
