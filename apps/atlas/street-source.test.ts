import { describe, expect, test } from "bun:test";
import { atIndex } from "./must.ts";
import {
  MAX_RESPAWNS,
  openStreetSource,
  type StreetSource,
  type StreetWorkerLike,
} from "./street-source.ts";
import { DRAW_GEOMETRY_CACHE_TILES, DRAW_SIMPLIFIED_CACHE_TILES } from "./street-worker.ts";
import type { LineBatch } from "./tiger/lines.ts";
import { STREET_TILE_MICRO } from "./tiger/street-grid.ts";

class FakeWorker implements StreetWorkerLike {
  posted: { type: string; seq?: number; box?: number[]; z?: number }[] = [];
  terminated = false;
  #msg: ((e: { data: unknown }) => void) | null = null;
  #err: ((e: unknown) => void) | null = null;
  constructor(readonly autoReady = true) {}
  set onmessage(fn: ((e: { data: unknown }) => void) | null) {
    this.#msg = fn;
  }
  set onerror(fn: ((e: unknown) => void) | null) {
    this.#err = fn;
  }
  postMessage(m: unknown): void {
    const msg = m as { type: string; seq?: number; box?: number[]; z?: number };
    this.posted.push(msg);
    if (msg.type === "open" && this.autoReady) this.emit({ type: "ready" });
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

const blob = new Blob([]);
const files = { streets: blob, lines: blob, places: blob, classes: [] };

function fleet() {
  const workers: FakeWorker[] = [];
  const spawn = () => {
    const w = new FakeWorker();
    workers.push(w);
    return w;
  };
  // Warnings are captured, not printed: the failure paths expect them.
  const warnings: string[] = [];
  const options = { warn: (...a: unknown[]) => warnings.push(a.map(String).join(" ")) };
  return { workers, spawn, warnings, options, live: () => workers.filter((w) => !w.terminated) };
}

// A plain lon/lat screen: 1 px = `deg` degrees, the screen's top-left at (lon0, lat0).
const screen =
  (lon0: number, lat0: number, deg: number) =>
  (sx: number, sy: number): [number, number] => [lon0 + sx * deg, lat0 - sy * deg];

const batch = (n: number): LineBatch => ({
  cls: "P",
  coords: new Int32Array(2 * n),
  starts: Uint32Array.from([0, n]),
});
const roads = (seq: number, n = 2) => ({
  type: "roads",
  seq,
  batches: [batch(n)],
  landmarks: [{ lon: -72.7, lat: 41.8, name: "Old State House" }],
});

describe("StreetSource", () => {
  test("a stale seq is dropped", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.001));
    src.refresh(800, 600, screen(-72, 42, 0.001));
    const [v1, v2] = w.views();
    w.emit(roads(must(v1?.seq), 5));
    expect(loads).toBe(0);
    expect(src.batches).toEqual([]);
    w.emit(roads(must(v2?.seq), 3));
    expect(loads).toBe(1);
    expect(atIndex(src.batches, 0).coords.length).toBe(6);
    expect(src.signature).toBe(`atlas-1992:${String(v2?.seq)}`);
    expect(src.cities[0]?.name).toBe("Old State House");
  });

  test("an answer after an edition switch (dispose) is ignored", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.001));
    const sig = src.signature;
    src.dispose();
    expect(w.terminated).toBe(true);
    w.emit(roads(must(w.views()[0]?.seq)));
    expect(loads).toBe(0);
    expect(src.batches).toEqual([]);
    expect(src.signature).toBe(sig);
    src.refresh(800, 600, screen(-72, 41, 0.001));
    expect(w.views().length).toBe(1);
    expect(f.workers.length).toBe(1);
  });

  test("worker death respawns, re-opens and re-posts the last view", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    const w0 = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.001));
    const v0 = must(w0.views()[0]);
    w0.die();
    expect(w0.terminated).toBe(true);
    const w1 = atIndex(f.workers, 1);
    expect(w1.posted[0]?.type).toBe("open");
    const v1 = must(w1.views()[0]);
    expect(v1.box).toEqual(must(v0.box));
    expect(v1.z).toBe(must(v0.z));
    expect(must(v1.seq)).toBeGreaterThan(must(v0.seq));
    // The dead worker's late answer never lands.
    let loads = 0;
    src.onLoad = () => loads++;
    w0.emit(roads(must(v1.seq)));
    expect(loads).toBe(0);
    w1.emit(roads(must(v1.seq)));
    expect(loads).toBe(1);
    // An error report from the worker respawns the same way.
    src.refresh(800, 600, screen(-71, 42, 0.001));
    const v2 = must(w1.views()[1]);
    w1.emit({ type: "error", seq: v2.seq, message: "bad tile" });
    expect(w1.terminated).toBe(true);
    expect(must(atIndex(f.workers, 2).views()[0]).box).toEqual(must(v2.box));
    expect(f.warnings).toEqual([
      "[atlas-street] street worker failed: boom",
      "[atlas-street] street worker failed: bad tile",
    ]);
  });

  test("a failing view stops respawning after MAX_RESPAWNS, and a changed view tries again", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    src.refresh(800, 600, screen(-73, 42, 0.001));
    for (let i = 0; i <= MAX_RESPAWNS; i++) atIndex(f.workers, f.workers.length - 1).die();
    expect(f.workers.length).toBe(MAX_RESPAWNS + 1);
    expect(f.live().length).toBe(0);
    src.refresh(800, 600, screen(-70, 42, 0.001));
    expect(f.live().length).toBe(1);
    expect(atIndex(f.workers, f.workers.length - 1).views().length).toBe(1);
    expect(f.warnings.length).toBe(MAX_RESPAWNS + 1);
  });

  test("a first open that fails rejects", async () => {
    const spawn = () => {
      const w = new FakeWorker(false);
      queueMicrotask(() => {
        w.emit({ type: "error", seq: -1, message: "streets.bin: magic ATS2" });
      });
      return w;
    };
    let caught: unknown = null;
    await openStreetSource(files, "atlas-1992", spawn).catch((e: unknown) => {
      caught = e;
    });
    expect(String(caught)).toContain("magic ATS2");
  });

  test("refresh with an unchanged view posts nothing", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    src.refresh(800, 600, screen(-73, 42, 0.001), 0.5);
    src.refresh(800, 600, screen(-73, 42, 0.001), 0.5);
    // A pan smaller than one granule (1/8 screen) posts nothing either.
    src.refresh(800, 600, screen(-73 + 0.00001, 42, 0.001), 0.5);
    expect(w.views().length).toBe(1);
    // An answer, and the redraw it triggers, posts nothing.
    let redraws = 0;
    src.onLoad = () => {
      redraws++;
      src.refresh(800, 600, screen(-73, 42, 0.001), 0.5);
    };
    w.emit(roads(must(w.views()[0]?.seq)));
    expect(redraws).toBe(1);
    expect(w.views().length).toBe(1);
  });

  test("the posted box is the screen grown by `margin` on every side", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    const deg = 0.001;
    src.refresh(800, 600, screen(-73, 42, deg), 0.5);
    const v = must(w.views()[0]);
    const [bw, bs, be, bn] = must(v.box) as [number, number, number, number];
    // The grown screen: 400 px west and east, 300 px north and south.
    const gw = -73 - 400 * deg;
    const ge = -73 + 1200 * deg;
    const gn = 42 + 300 * deg;
    const gs = 42 - 900 * deg;
    // Snapped outward by less than one granule (an eighth of the screen at the zoom).
    const z = must(v.z);
    const granule = (800 / 8) * (360 / (256 * 2 ** z));
    for (const [outer, inner] of [
      [gw, bw],
      [gs, bs],
    ] as const) {
      expect(inner).toBeLessThanOrEqual(outer + 1e-9);
      expect(outer - inner).toBeLessThan(granule);
    }
    for (const [outer, inner] of [
      [ge, be],
      [gn, bn],
    ] as const) {
      expect(inner).toBeGreaterThanOrEqual(outer - 1e-9);
      expect(inner - outer).toBeLessThan(granule);
    }
    expect(z).toBe(Math.round(Math.log2(360 / (256 * deg))));
  });

  test("the worker's tile caches hold one whole z10 view of a 2560×1440 map", async () => {
    // A view's tiles (the posted box and one ring west and south) must all
    // stay cached, or every 1/8-screen pan re-decodes most of them: at 4,096
    // a 1920×1080 Wyoming 2006 z10 view (6,605 tiles) did (Task 11).
    const f = fleet();
    const src = await openStreetSource(files, "atlas-2006", f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    const k = Math.cos((38 * Math.PI) / 180);
    const deg = 360 / (256 * 2 ** 10); // longitude per px at z10
    src.refresh(2560, 1440, (sx, sy) => [-108 + sx * deg, 44 - sy * deg * k], 0.5);
    const v = must(w.views()[0]);
    expect(v.z).toBe(10);
    const [bw, bs, be, bn] = must(v.box) as [number, number, number, number];
    const T = STREET_TILE_MICRO / 1e6;
    const across = Math.floor(be / T) - Math.floor(bw / T) + 2;
    const down = Math.floor(bn / T) - Math.floor(bs / T) + 2;
    expect(across * down).toBeLessThanOrEqual(DRAW_GEOMETRY_CACHE_TILES);
    expect(across * down).toBeLessThanOrEqual(DRAW_SIMPLIFIED_CACHE_TILES);
  });

  // Held answers: a pan posts a view every granule, but the map only takes
  // a new answer when it must, so it does not rebuild once per granule.
  // 1 px = 0.001°, 800 px wide, margin 0.5: a posted box reaches at least
  // 400 px past each side of the screen, and at most one granule (~137 px) more.
  const lonAt = (px: number) => -73 + px * 0.001;
  const pan = (src: StreetSource, px: number) => {
    src.refresh(800, 600, screen(lonAt(px), 42, 0.001), 0.5);
  };
  // Shows an answer at 0 px, then holds the one for a pan to 200 px.
  const holdOne = (src: StreetSource, w: FakeWorker) => {
    pan(src, 0);
    w.emit(roads(must(w.views().at(-1)?.seq), 1));
    pan(src, 200);
    w.emit(roads(must(w.views().at(-1)?.seq), 2));
  };

  test("an answer arriving while the shown one still covers the screen is held", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    pan(src, 0);
    const v1 = must(w.views()[0]?.seq);
    w.emit(roads(v1, 1));
    expect(loads).toBe(1);
    pan(src, 200);
    const v2 = must(w.views()[1]?.seq);
    w.emit(roads(v2, 2));
    // Held: no redraw, nothing shown changes.
    expect(loads).toBe(1);
    expect(src.signature).toBe(`atlas-1992:${String(v1)}`);
    expect(atIndex(src.batches, 0).coords.length).toBe(2);
    // The screen leaves the shown box: the refresh shows the held answer in
    // the draw that asked (no extra redraw), then posts the new view.
    pan(src, 600);
    expect(src.signature).toBe(`atlas-1992:${String(v2)}`);
    expect(atIndex(src.batches, 0).coords.length).toBe(4);
    expect(loads).toBe(1);
    expect(w.views().length).toBe(3);
  });

  test("adoptHeld shows a held answer only when it covers the screen", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    const w = atIndex(f.workers, 0);
    pan(src, 0);
    const v1 = must(w.views()[0]?.seq);
    w.emit(roads(v1, 1));
    pan(src, 200);
    const v2 = must(w.views()[1]?.seq);
    w.emit(roads(v2, 2));
    // Back west of where v2 was asked: v1 still covers, v2 does not.
    pan(src, -380);
    expect(src.adoptHeld()).toBe(false);
    expect(src.signature).toBe(`atlas-1992:${String(v1)}`);
    pan(src, 200);
    expect(src.adoptHeld()).toBe(true);
    expect(src.signature).toBe(`atlas-1992:${String(v2)}`);
    expect(src.adoptHeld()).toBe(false);
  });

  test("a held answer is dropped by a view at another zoom, a worker failure and dispose", async () => {
    const f = fleet();
    const src = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    let loads = 0;
    src.onLoad = () => loads++;
    const w = atIndex(f.workers, 0);
    holdOne(src, w);
    expect(loads).toBe(1);
    // Zoomed out a level: the held answer is for the old zoom.
    src.refresh(800, 600, screen(lonAt(200), 42, 0.002), 0.5);
    expect(src.adoptHeld()).toBe(false);
    const v3 = must(w.views().at(-1)?.seq);
    w.emit(roads(v3, 3));
    expect(loads).toBe(2);
    expect(src.signature).toBe(`atlas-1992:${String(v3)}`);

    const g = await openStreetSource(files, "atlas-1993", f.spawn, f.options);
    const gw = must(f.workers.at(-1));
    holdOne(g, gw);
    const sig = g.signature;
    gw.die();
    expect(f.warnings.length).toBe(1);
    expect(g.adoptHeld()).toBe(false);
    expect(g.signature).toBe(sig);

    const h = await openStreetSource(files, "atlas-1994", f.spawn, f.options);
    holdOne(h, must(f.workers.at(-1)));
    const hsig = h.signature;
    h.dispose();
    expect(h.adoptHeld()).toBe(false);
    expect(h.signature).toBe(hsig);
  });

  test("ten dataset swaps (Play) leave exactly one live fake worker; dispose twice is a no-op", async () => {
    const f = fleet();
    let shown = await openStreetSource(files, "atlas-1992", f.spawn, f.options);
    for (let i = 0; i < 9; i++) {
      const next = await openStreetSource(files, `atlas-${String(1993 + i)}`, f.spawn, f.options);
      shown.dispose();
      shown = next;
    }
    expect(f.workers.length).toBe(10);
    expect(f.live().length).toBe(1);
    shown.dispose();
    shown.dispose();
    expect(f.live().length).toBe(0);
    expect(f.workers.length).toBe(10);
  });
});

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("missing");
  return v;
}
