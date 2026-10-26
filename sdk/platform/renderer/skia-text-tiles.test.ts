import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaTextTiles, visibleTextTiles } from "./skia-text-tiles.ts";
import type { RasterParagraphInput, TextRasterResult, TextRasterTile } from "./skia-text-raster.ts";
import type { TextMeasureScope } from "./skia-deferred-measure.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const input: RasterParagraphInput = {
  text: "word ".repeat(1000),
  style: { size: 14 },
  width: 180,
  color: [0, 0, 0, 1],
  colors: {},
  styled: null,
  wrap: null,
};
const metrics = {
  width: 180,
  height: 3000,
  baseline: 14,
  minContentWidth: 10,
  maxContentWidth: 20000,
  lines: 200,
};
const result = (): TextRasterResult => ({
  width: 512,
  height: 512,
  pixels: new Uint8Array(512 * 512 * 4),
  metrics,
  icons: [],
});
function fixture() {
  const requests: TextRasterTile[] = [];
  const textPrefixes: string[] = [];
  const pending: ((result: TextRasterResult) => void)[] = [];
  const tiles = new SkiaTextTiles(
    kit,
    (request, tile) => {
      requests.push(tile);
      textPrefixes.push(request.text.slice(0, 1));
      return new Promise((resolve) => pending.push(resolve));
    },
    () => {},
  );
  const surface = kit.MakeSurface(200, 100)!,
    canvas = surface.getCanvas();
  let changed = 0,
    version = 0;
  const owner: TextMeasureScope = {
    version: () => version,
    active: () => true,
    changed: () => changed++,
  };
  return {
    tiles,
    canvas,
    requests,
    textPrefixes,
    pending,
    owner,
    changed: () => changed,
    edit: () => version++,
    draw() {
      tiles.beginFrame();
      tiles.draw(canvas, input, 0, 0, metrics, null, null, owner);
    },
    dispose() {
      tiles.dispose();
      surface.dispose();
    },
  };
}
test("visible tiles follow clip and inverse transform, not full paragraph height", () => {
  const surface = kit.MakeSurface(400, 600)!;
  const canvas = surface.getCanvas();
  try {
    expect(visibleTextTiles(canvas, 0, 0, 350, metrics)?.map((t) => t.top)).toEqual([0, 512]);
    canvas.translate(0, -1024);
    expect(visibleTextTiles(canvas, 0, 0, 350, metrics)?.map((t) => t.top)).toEqual([1024, 1536]);
    canvas.scale(2, 2);
    expect(visibleTextTiles(canvas, 0, 0, 350, metrics)?.every((t) => t.scale === 2)).toBe(true);
  } finally {
    surface.dispose();
  }
});
test("tile completion invalidates its owner and repeat paints reuse the image", async () => {
  const f = fixture();
  try {
    f.draw();
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.changed()).toBe(1);
    f.draw();
    f.draw();
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
  } finally {
    f.dispose();
  }
});
test("scroll supersedes queued tiles and discards the old viewport's late result", async () => {
  const f = fixture();
  try {
    f.draw();
    await Bun.sleep(0);
    f.canvas.translate(0, -1024);
    f.draw();
    f.canvas.translate(0, -1024);
    f.draw();
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.requests.map((t) => t.top)).toEqual([0, 2048]);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    f.draw();
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
  } finally {
    f.dispose();
  }
});
test("failed raster work retries a bounded number of times without throwing from draw", async () => {
  const surface = kit.MakeSurface(200, 100)!;
  let calls = 0;
  const tiles = new SkiaTextTiles(
    kit,
    () => {
      calls++;
      return Promise.reject(new Error("worker crash"));
    },
    () => {},
  );
  try {
    for (let i = 0; i < 8; i++) {
      tiles.beginFrame();
      tiles.draw(surface.getCanvas(), input, 0, 0, metrics, null, null);
      await Bun.sleep(0);
    }
    expect(calls).toBe(3);
  } finally {
    tiles.dispose();
    surface.dispose();
  }
});
test("disposed and edited owners do not receive obsolete raster completion", async () => {
  const f = fixture();
  f.draw();
  await Bun.sleep(0);
  f.edit();
  f.pending.shift()!(result());
  await Bun.sleep(0);
  expect(f.changed()).toBe(0);
  f.draw();
  await Bun.sleep(0);
  f.dispose();
  f.pending.shift()!(result());
  await Bun.sleep(0);
  expect(f.changed()).toBe(0);
});

test("large clips reduce tile resolution rather than truncating visible content", () => {
  const canvas = {
    getTotalMatrix: () => [1, 0, 0, 0, 1, 0, 0, 0, 1],
    getDeviceClipBounds: () => new Int32Array([0, 0, 16000, 9000]),
  } as Parameters<typeof visibleTextTiles>[0];
  const tiles = visibleTextTiles(canvas, 0, 0, 16000, { ...metrics, width: 16000, height: 9000 })!;
  expect(tiles.length).toBeLessThanOrEqual(48);
  expect(Math.max(...tiles.map((t) => t.left + t.width))).toBeGreaterThanOrEqual(16000);
  expect(Math.max(...tiles.map((t) => t.top + t.height))).toBeGreaterThanOrEqual(9000);
});

test("a full tile queue wakes waiting owners when admission becomes available", async () => {
  const f = fixture();
  const owners = Array.from({ length: 66 }, () => {
    let changed = 0;
    return { version: () => 0, active: () => true, changed: () => changed++, count: () => changed };
  });
  const tall = { ...metrics, height: 40000 };
  try {
    for (let i = 0; i < owners.length; i++) {
      f.canvas.save();
      f.canvas.translate(0, -i * 512);
      // The waiting owner belongs to a different entry from the running
      // tile, so an entry-wide completion notification cannot wake it.
      const request = i >= 64 ? { ...input, text: `${input.text}other` } : input;
      f.tiles.draw(f.canvas, request, 0, 0, tall, null, null, owners[i]);
      f.canvas.restore();
    }
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
    expect(owners[65].count()).toBe(0);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
    expect(owners[65].count()).toBeGreaterThan(0);
  } finally {
    f.dispose();
  }
});

test("input-size eviction drops queued paragraphs and late running results", async () => {
  const f = fixture();
  try {
    // Three entries exceed the eight-million-code-unit budget, well before
    // the entry-count cap. The first is running and the second is queued.
    for (let i = 0; i < 4; i++)
      f.tiles.draw(
        f.canvas,
        { ...input, text: String(i).repeat(3_000_000) },
        0,
        0,
        metrics,
        null,
        null,
        { version: () => 0, active: () => true, changed: () => {} },
      );
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
    // Evicted running output was not retained as a GPU image.
    expect(f.tiles.resourceCount).toBe(0);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(3);
    f.pending.shift()!(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(3);
    expect(f.textPrefixes).toEqual(["0", "2", "3"]);
  } finally {
    f.dispose();
  }
});
