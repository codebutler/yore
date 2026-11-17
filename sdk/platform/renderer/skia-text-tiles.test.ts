import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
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
  glyphs: [],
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
  const surface = requireFixture(
      kit.MakeSurface(200, 100),
      "skia-text-tiles.test.ts:49: expected kit.MakeSurface(200, 100)",
    ),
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
  const surface = requireFixture(
    kit.MakeSurface(400, 600),
    "skia-text-tiles.test.ts:78: expected kit.MakeSurface(400, 600)",
  );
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
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:98: expected f.pending.shift()",
    )(result());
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
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:118: expected f.pending.shift()",
    )(result());
    await Bun.sleep(0);
    expect(f.requests.map((t) => t.top)).toEqual([0, 2048]);
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:121: expected f.pending.shift()",
    )(result());
    await Bun.sleep(0);
    f.draw();
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
  } finally {
    f.dispose();
  }
});
test("failed raster work retries a bounded number of times without throwing from draw", async () => {
  const surface = requireFixture(
    kit.MakeSurface(200, 100),
    "skia-text-tiles.test.ts:129: expected kit.MakeSurface(200, 100)",
  );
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
  requireFixture(
    f.pending.shift(),
    "skia-text-tiles.test.ts:158: expected f.pending.shift()",
  )(result());
  await Bun.sleep(0);
  expect(f.changed()).toBe(0);
  f.draw();
  await Bun.sleep(0);
  f.dispose();
  requireFixture(
    f.pending.shift(),
    "skia-text-tiles.test.ts:164: expected f.pending.shift()",
  )(result());
  await Bun.sleep(0);
  expect(f.changed()).toBe(0);
});

test("large clips preserve full device resolution and complete coverage", () => {
  const canvas = {
    getTotalMatrix: () => [3, 0, 0, 0, 3, 0, 0, 0, 1],
    getDeviceClipBounds: () => new Int32Array([0, 0, 16000, 9000]),
  } as Parameters<typeof visibleTextTiles>[0];
  const tiles = requireFixture(
    visibleTextTiles(canvas, 0, 0, 16000, { ...metrics, width: 16000, height: 9000 }),
    "skia-text-tiles.test.ts:172: expected visibleTextTiles(canvas, 0, 0, 16000, { ...metrics, width: 16000, height: 9000 })",
  );
  expect(tiles.every((tile) => tile.scale === 3)).toBe(true);
  expect(Math.max(...tiles.map((t) => t.left + t.width))).toBeGreaterThanOrEqual(16000 / 3);
  expect(Math.max(...tiles.map((t) => t.top + t.height))).toBeGreaterThanOrEqual(9000 / 3);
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
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:200: expected f.pending.shift()",
    )(result());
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
    for (let i = 0; i < 4; i++) {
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
      if (i === 0) await Bun.sleep(0);
    }
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:229: expected f.pending.shift()",
    )(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
    // Evicted running output was not retained as a GPU image.
    expect(f.tiles.resourceCount).toBe(0);
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:234: expected f.pending.shift()",
    )(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(3);
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:237: expected f.pending.shift()",
    )(result());
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(3);
    expect(f.textPrefixes).toEqual(["0", "2", "3"]);
  } finally {
    f.dispose();
  }
});

function pixels(canvas: ReturnType<typeof fixture>["canvas"]) {
  return canvas.readPixels(0, 0, {
    width: 200,
    height: 100,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  }) as Uint8Array;
}

test("selection and hover keep ready pixels; theme replacement keeps stale pixels until ready", async () => {
  const f = fixture();
  const styled = {
    ...input,
    styled: {
      state: {
        text: input.text,
        ranges: [{ start: 0, end: 20, link: 0, format: {} }],
        links: [{ href: "https://example.test", hover: { foreground: "accent" as const } }],
      },
    },
    colors: { '"accent"': [0, 0, 1, 1] },
  };
  const draw = (request = styled, selection: Parameters<typeof f.tiles.draw>[6] = null) => {
    f.canvas.clear(kit.WHITE);
    f.tiles.beginFrame();
    f.tiles.draw(
      f.canvas,
      request,
      0,
      0,
      metrics,
      selection,
      { color: () => kit.BLUE, icon: () => {} },
      f.owner,
    );
  };
  try {
    draw();
    await Bun.sleep(0);
    const ready = result();
    for (let i = 0; i < ready.pixels.length; i += 4) {
      ready.pixels[i] = 255;
      ready.pixels[i + 3] = 255;
    }
    requireFixture(
      f.pending.shift(),
      "skia-text-tiles.test.ts:291: expected f.pending.shift()",
    )(ready);
    await Bun.sleep(0);
    draw();
    const before = pixels(f.canvas);
    draw(styled, { from: 0, to: 4, color: kit.BLUE });
    expect(pixels(f.canvas)).toEqual(before);
    draw(styled, { from: 0, to: 5, color: kit.BLUE });
    expect(pixels(f.canvas)).toEqual(before);
    draw({ ...styled, styled: { ...styled.styled, hoverLink: 0 } } as typeof styled);
    expect(pixels(f.canvas)).toEqual(before);
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(1);
    draw({ ...styled, color: [0, 1, 0, 1] });
    expect(pixels(f.canvas)).toEqual(before);
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
  } finally {
    f.dispose();
  }
});

test("failed tiles use bounded fallback, and a successful respawn permits recovery", async () => {
  const surface = requireFixture(
    kit.MakeSurface(200, 100),
    "skia-text-tiles.test.ts:311: expected kit.MakeSurface(200, 100)",
  );
  let fail = true,
    calls = 0,
    fallback = 0;
  const tiles = new SkiaTextTiles(
    kit,
    () => {
      return fixturePromise(() => {
        calls++;
        if (fail) throw new Error("load failure");
        return result();
      });
    },
    () => {},
  );
  const owner = { active: () => true, version: () => 0, changed: () => {} };
  const draw = (request = input, scope = owner) => {
    tiles.beginFrame();
    tiles.draw(surface.getCanvas(), request, 0, 0, metrics, null, null, scope, () => fallback++);
  };
  try {
    for (let i = 0; i < 6; i++) {
      draw();
      await Bun.sleep(0);
    }
    expect(calls).toBe(3);
    expect(fallback).toBeGreaterThan(0);
    fail = false;
    draw({ ...input, text: input.text + "other" }, { ...owner });
    await Bun.sleep(0);
    draw();
    await Bun.sleep(0);
    expect(calls).toBe(5);
  } finally {
    tiles.dispose();
    surface.dispose();
  }
});

test("GPU-bound image admission is limited to two MiB per frame", async () => {
  const surface = requireFixture(
    kit.MakeSurface(200, 1200),
    "skia-text-tiles.test.ts:349: expected kit.MakeSurface(200, 1200)",
  );
  let ready = 0;
  const tiles = new SkiaTextTiles(
    kit,
    () => {
      return fixturePromise(() => {
        ready++;
        return result();
      });
    },
    () => {},
  );
  const draw = () => tiles.draw(surface.getCanvas(), input, 0, 0, metrics, null, null);
  try {
    tiles.beginFrame();
    draw();
    await Bun.sleep(0);
    expect(ready).toBe(3);
    tiles.beginFrame();
    draw();
    expect(tiles.resourceCount).toBe(2);
    tiles.beginFrame();
    draw();
    expect(tiles.resourceCount).toBe(3);
  } finally {
    tiles.dispose();
    surface.dispose();
  }
});

test("owner closure, edits and width changes send explicit worker drops", async () => {
  const surface = requireFixture(
    kit.MakeSurface(200, 100),
    "skia-text-tiles.test.ts:378: expected kit.MakeSurface(200, 100)",
  );
  const dropped: RasterParagraphInput[] = [];
  const tiles = new SkiaTextTiles(
    kit,
    () => fixturePromise(() => result()),
    () => {},
    (request) => dropped.push(request),
  );
  let active = true;
  const owner = { active: () => active, version: () => 0, changed: () => {} };
  try {
    tiles.draw(surface.getCanvas(), input, 0, 0, metrics, null, null, owner);
    await Bun.sleep(0);
    tiles.draw(surface.getCanvas(), { ...input, width: 150 }, 0, 0, metrics, null, null, owner);
    await Bun.sleep(0);
    expect(dropped.map((r) => r.width)).toEqual([180]);
    active = false;
    tiles.beginFrame();
    expect(dropped.map((r) => r.width)).toEqual([180, 150]);
  } finally {
    tiles.dispose();
    surface.dispose();
  }
});

test("icons replay under the tile image, so a badge's label in the image stays on its glyph", async () => {
  const f = fixture();
  const draw = () => {
    f.canvas.clear(kit.WHITE);
    f.tiles.beginFrame();
    f.tiles.draw(
      f.canvas,
      input,
      0,
      0,
      metrics,
      null,
      {
        color: () => kit.BLUE,
        icon: (_name, rect) => {
          const blue = new kit.Paint();
          blue.setColor(kit.BLUE);
          f.canvas.drawRect(kit.XYWHRect(rect.left, rect.top, rect.width, rect.height), blue);
          blue.delete();
        },
      },
      f.owner,
    );
  };
  try {
    draw();
    await Bun.sleep(0);
    const ready: TextRasterResult = {
      ...result(),
      icons: [
        {
          name: "shield-us",
          rect: { left: 0, top: 0, width: 16, height: 16 },
          color: [0, 0, 1, 1],
          badge: true,
        },
      ],
    };
    // The image is opaque red where the label would be: the top-left 8×8.
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const i = (y * 512 + x) * 4;
        ready.pixels[i] = 255;
        ready.pixels[i + 3] = 255;
      }
    requireFixture(f.pending.shift(), "expected f.pending.shift()")(ready);
    await Bun.sleep(0);
    draw();
    const at = (x: number, y: number) => {
      const p = f.canvas.readPixels(x, y, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }) as Uint8Array;
      return [p[0], p[1], p[2]];
    };
    // The image (the label) is over the icon; the icon shows beside it.
    expect(at(2, 2)).toEqual([255, 0, 0]);
    expect(at(12, 12)).toEqual([0, 0, 255]);
  } finally {
    f.dispose();
  }
});

test("a plain icon still draws over the tile image (a highlight or chip under it)", async () => {
  const f = fixture();
  const draw = () => {
    f.canvas.clear(kit.WHITE);
    f.tiles.beginFrame();
    f.tiles.draw(
      f.canvas,
      input,
      0,
      0,
      metrics,
      null,
      {
        color: () => kit.BLUE,
        icon: (_name, rect) => {
          const blue = new kit.Paint();
          blue.setColor(kit.BLUE);
          f.canvas.drawRect(kit.XYWHRect(rect.left, rect.top, rect.width, rect.height), blue);
          blue.delete();
        },
      },
      f.owner,
    );
  };
  try {
    draw();
    await Bun.sleep(0);
    const ready: TextRasterResult = {
      ...result(),
      icons: [
        {
          name: "shield-us",
          rect: { left: 0, top: 0, width: 16, height: 16 },
          color: [0, 0, 1, 1],
        },
      ],
    };
    // The image is opaque red where the label would be: the top-left 8×8.
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const i = (y * 512 + x) * 4;
        ready.pixels[i] = 255;
        ready.pixels[i + 3] = 255;
      }
    requireFixture(f.pending.shift(), "expected f.pending.shift()")(ready);
    await Bun.sleep(0);
    draw();
    const at = (x: number, y: number) => {
      const p = f.canvas.readPixels(x, y, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }) as Uint8Array;
      return [p[0], p[1], p[2]];
    };
    // The icon is over the image: the opaque red under it never covers it.
    expect(at(2, 2)).toEqual([0, 0, 255]);
    expect(at(12, 12)).toEqual([0, 0, 255]);
  } finally {
    f.dispose();
  }
});
