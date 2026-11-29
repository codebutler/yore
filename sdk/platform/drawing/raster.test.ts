import { required as requireFixture } from "../../std/testing/required.ts";
import { afterAll, expect, test } from "bun:test";
import { themePalette } from "../theme-palette.ts";
import type { PainterCommand } from "./recording-surface.ts";
import { createRasterizer, diffImages, type RasterImage } from "./raster.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import type { PaintSpec } from "./surfaces.ts";

const raster = createRasterizer();
afterAll(() => {
  raster.dispose();
});

function fill(color: string): PaintSpec {
  return {
    color,
    alpha: 1,
    mode: "fill",
    strokeWidth: 1,
    cap: "butt",
    join: "miter",
    miter: 4,
    antialias: true,
    blend: "sourceOver",
    shader: null,
    pathEffect: null,
    maskFilter: null,
    imageFilter: null,
  };
}

function pixel(img: RasterImage, x: number, y: number): number[] {
  const i = (y * img.width + x) * 4;
  return Array.from(img.rgba.subarray(i, i + 4));
}

const FRAME: PainterCommand[] = [
  { op: "clear", color: "window" },
  { op: "drawRect", x: 2, y: 2, width: 4, height: 4, paint: fill("accent") },
];

test("a recorded frame rasterises with theme colours resolved for its scheme", async () => {
  const img = await raster.rasterize(FRAME, { width: 10, height: 10 }, "light");
  expect(img.width).toBe(10);
  expect(img.height).toBe(10);
  expect(img.rgba.length).toBe(400);
  const palette = themePalette("light");
  expect(pixel(img, 1, 1)).toEqual([...palette.window.rgb, 255]);
  expect(pixel(img, 4, 4)).toEqual([...palette.accent.rgb, 255]);
});

test("drawText changes pixels (the UI face is loaded)", async () => {
  const size = { width: 40, height: 20 };
  const blank = await raster.rasterize([], size, "light");
  const text = await raster.rasterize(
    [
      {
        op: "drawText",
        text: "Hi",
        x: 2,
        y: 16,
        paint: fill("#000000"),
        font: { name: "", size: 16, bold: false, italic: false, underline: false },
      },
    ],
    size,
    "light",
  );
  expect(
    requireFixture(diffImages(blank, text), "raster.test.ts:66: expected diffImages(blank, text)")
      .differing,
  ).toBeGreaterThan(0);
});

test("encodePng writes a PNG that decodes back to the same pixels", async () => {
  const img = await raster.rasterize(FRAME, { width: 10, height: 10 }, "dark");
  const png = await raster.encodePng(img);
  expect(Array.from(png.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  const back = await raster.decodePng(png);
  expect(back.width).toBe(10);
  expect(back.height).toBe(10);
  expect(Array.from(back.rgba)).toEqual(Array.from(img.rgba));
});

test("diffImages counts differing pixels and marks them red", () => {
  const a: RasterImage = { width: 2, height: 2, rgba: new Uint8Array(16).fill(200) };
  const b: RasterImage = { width: 2, height: 2, rgba: new Uint8Array(a.rgba) };
  b.rgba[4 * 3 + 1] = 0;
  const result = requireFixture(diffImages(a, b), "raster.test.ts:83: expected diffImages(a, b)");
  expect(result.differing).toBe(1);
  expect(pixel(result.diff, 1, 1)).toEqual([255, 0, 0, 255]);
  expect(pixel(result.diff, 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(result.diff, 1, 0)).toEqual([0, 0, 0, 0]);
  expect(
    requireFixture(diffImages(a, a), "raster.test.ts:88: expected diffImages(a, a)").differing,
  ).toBe(0);
  expect(diffImages(a, { width: 1, height: 4, rgba: new Uint8Array(16) })).toBeNull();
});

test("diff compares two images off the caller's thread, with the changed areas", async () => {
  const a = await raster.rasterize(FRAME, { width: 40, height: 40 }, "light");
  const b = await raster.rasterize(
    [...FRAME, { op: "drawRect", x: 30, y: 30, width: 4, height: 4, paint: fill("#000000") }],
    { width: 40, height: 40 },
    "light",
  );
  const found = requireFixture(
    await raster.diff(a, b),
    "raster.test.ts:99: expected (await raster.diff(a, b))",
  );
  expect(found.differing).toBe(16);
  expect(found.regions).toEqual([{ x: 16, y: 16, width: 24, height: 24 }]);
  expect(pixel(found.diff as RasterImage, 31, 31)).toEqual([255, 0, 0, 255]);
  // The caller keeps its images.
  expect(a.rgba.length).toBe(40 * 40 * 4);
  expect(
    requireFixture(
      await raster.diff(a, a),
      "raster.test.ts:105: expected (await raster.diff(a, a))",
    ),
  ).toMatchObject({ differing: 0, regions: [] });
  expect(await raster.diff(a, { width: 1, height: 1, rgba: new Uint8Array(4) })).toBeNull();
});

/** A stand-in raster worker: answers the requests it is told to, ignores
 *  the rest (a hang), and records what it was sent. */
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { preventDefault(): void; message: string }) => void) | null = null;
  readonly sent: { op: string; id?: number }[] = [];
  terminated = false;
  constructor(readonly hang: boolean) {}
  postMessage(message: { op: string; id?: number }): void {
    this.sent.push(message);
    if (this.hang || message.op === "init") return;
    const reply = { id: message.id, result: new Uint8Array([1, 2, 3]) };
    queueMicrotask(() => this.onmessage?.({ data: reply }));
  }
  terminate(): void {
    this.terminated = true;
  }
}

test("a hung raster worker times out: in-flight requests reject, it is stopped, and the next request gets a fresh one", async () => {
  const spawned: FakeWorker[] = [];
  const worker = createRasterizer({
    timeoutMs: 30,
    spawnWorker: () => {
      const w = new FakeWorker(spawned.length === 0);
      spawned.push(w);
      return w as unknown as Worker;
    },
  });
  const image: RasterImage = { width: 1, height: 1, rgba: new Uint8Array(4) };
  const settled = await Promise.allSettled([worker.encodePng(image), worker.encodePng(image)]);
  for (const s of settled) {
    expect(s.status).toBe("rejected");
    expect(String((s as PromiseRejectedResult).reason)).toMatch(/did not answer within 30 ms/);
  }
  expect(spawned.length).toBe(1);
  expect(spawned[0].terminated).toBe(true);
  // The next request respawns, and is answered.
  expect(Array.from(await worker.encodePng(image))).toEqual([1, 2, 3]);
  expect(spawned.length).toBe(2);
  expect(spawned[1].sent.map((m) => m.op)).toEqual(["init", "encode"]);
  worker.dispose();
});

test("an answered request clears its timeout: the worker is kept", async () => {
  const spawned: FakeWorker[] = [];
  const worker = createRasterizer({
    timeoutMs: 20,
    spawnWorker: () => {
      const w = new FakeWorker(false);
      spawned.push(w);
      return w as unknown as Worker;
    },
  });
  const image: RasterImage = { width: 1, height: 1, rgba: new Uint8Array(4) };
  await worker.encodePng(image);
  await new Promise((r) => setTimeout(r, 50));
  await worker.encodePng(image);
  expect(spawned.length).toBe(1);
  expect(spawned[0].terminated).toBe(false);
  worker.dispose();
});

test("the selected page worker factory chooses the worker rasterizer without inspecting document", async () => {
  const spawned: FakeWorker[] = [];
  const release = bindModuleWorkerFactory(() => {
    const worker = new FakeWorker(false);
    spawned.push(worker);
    return worker as unknown as Worker;
  });
  const rasterizer = createRasterizer();
  try {
    const image: RasterImage = { width: 1, height: 1, rgba: new Uint8Array(4) };
    expect(Array.from(await rasterizer.encodePng(image))).toEqual([1, 2, 3]);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].sent.map((message) => message.op)).toEqual(["init", "encode"]);
  } finally {
    rasterizer.dispose();
    await release();
  }
  expect(spawned[0].terminated).toBe(true);
});
