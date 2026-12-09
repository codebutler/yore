// A layer drawn moved must be exactly the picture drawn moved: every pixel,
// at every density, at the layer's edges too. These tests rasterize with the
// real CanvasKit (software) and compare whole frames to the pixel.
import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Paint, Path, type Painter } from "../../gui/drawing.ts";
import { makePainter } from "../../gui/internal/painters.ts";
import { themePalette } from "../theme-palette.ts";
import { KitSurface } from "./canvaskit-surface.ts";
import { CommandSurface } from "./command-surface.ts";
import { layerGeometry, layerPlacement, layerScaledPlacement, TransformStack } from "./layers.ts";
import { registerSurface, replayPicture, unregisterSurface } from "./surfaces.ts";
import type { DrawingPicture } from "./thread.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

const W = 160;
const H = 120;
const appearance = { colorScheme: "light" as const, palette: themePalette("light") };

function kitSurface(density: number): KitSurface {
  return new KitSurface(
    kit,
    (w, h) => kit.MakeSurface(w, h),
    { width: W, height: H, density },
    appearance,
    new Map(),
  );
}

/** A picture with what a seam would show: antialiased strokes at
 *  fractional positions, translucent overlaps, over an opaque fill.
 *
 *  Its strokes stay inside the canvas and the layer at every move below.
 *  CanvasKit's software rasterizer (the one these tests have) antialiases a
 *  path that crosses the clip's edge a little differently from one inside
 *  it (by a few levels, along the whole path), so a picture moved across
 *  an edge is not translation-invariant there whatever a layer does; the
 *  browser's GPU rasterizer is measured by Atlas's seam check
 *  (scripts/atlas/seam-check.mjs). */
function scene(p: Painter): void {
  p.drawRect(-200, -200, 600, 600, new Paint().color(Color.hex("#d8e4c8")));
  const road = new Paint().stroke(2.3).cap("round").join("round").color(Color.hex("#a03020"));
  const river = new Paint().stroke(5).color(Color.hex("#3060c0")).alpha(0.45);
  for (let i = 0; i < 12; i++) {
    const path = new Path().moveTo(40 + i * 5.37, 35 + ((i * 3.1) % 7));
    for (let k = 1; k < 6; k++) path.lineTo(40 + i * 5.37 + k * 4.3, 35 + k * 7.7 + (i % 5) * 1.3);
    p.drawPath(path, i % 3 ? road : river);
  }
  p.drawCircle(71.4, 57.7, 9.2, new Paint().color(Color.hex("#202020")).alpha(0.6));
}

function frame(s: KitSurface, n: number, density: number, draw: (p: Painter) => void): Uint8Array {
  registerSurface(1, s);
  const p = makePainter(1, n, W, H, density);
  draw(p);
  s.flush();
  unregisterSurface(1);
  const px = s.snapshot();
  if (!px) throw new Error("no pixels");
  return px.slice();
}

/** Channels that differ. Skia's matrices are 32-bit floats, so a picture
 *  translated by 7.3 and one translated by 0.3 then moved 7 device pixels
 *  can land a hair apart, and an edge exactly on a rounding boundary may
 *  then take the next coverage level: a handful of channels by a few
 *  levels (up to four) in a frame. FLOAT_SLACK allows that and nothing structural (a
 *  half-pixel blur or a one-pixel shift changes thousands). */
const FLOAT_SLACK = 8;
function differing(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

function maxDelta(a: Uint8Array, b: Uint8Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
  return m;
}

for (const density of [1, 2, 1.5, 1.25]) {
  test(`a layer moved is the picture moved, to the pixel (density ${String(density)})`, () => {
    const direct = kitSurface(density);
    const layered = kitSurface(density);
    let n = 0;
    // The layer is drawn once, at its own origin and moved by a whole
    // device pixel amount: the record origin matters as much as the move.
    const t0 = 0.3;
    frame(layered, ++n, density, (p) => {
      p.save();
      p.translate(t0, t0);
      expect(p.beginLayer("map", -40, -30, W + 80, H + 60)).toBe(false);
      scene(p);
      p.endLayer();
      p.restore();
    });
    const moves: [number, number][] = [
      [0, 0],
      [0.3, 0.3],
      [0.5, -0.5],
      [7.25, 3.75],
      [-19.6, 11.1],
      [23.33, -17.77],
    ];
    for (const [mx, my] of moves) {
      // The move a canvas can show without resampling: whole device pixels.
      const sx = t0 + Math.round(mx * density) / density;
      const sy = t0 + Math.round(my * density) / density;
      const want = frame(direct, n + 1, density, (p) => {
        p.save();
        p.translate(sx, sy);
        scene(p);
        p.restore();
      });
      const got = frame(layered, ++n, density, (p) => {
        expect(p.drawLayer("map", sx, sy)).toBe(true);
      });
      expect(differing(got, want)).toBeLessThanOrEqual(FLOAT_SLACK);
      expect(maxDelta(got, want)).toBeLessThanOrEqual(4);
    }
    direct.dispose();
    layered.dispose();
  });
}

test("a new size, density or theme lets the layers go; drawLayer then answers false", () => {
  const s = kitSurface(1);
  frame(s, 1, 1, (p) => {
    p.beginLayer("map", 0, 0, W, H);
    scene(p);
    p.endLayer();
  });
  frame(s, 2, 1, (p) => {
    expect(p.drawLayer("map", 0, 0)).toBe(true);
  });
  s.appearance({ colorScheme: "dark", palette: themePalette("dark") });
  frame(s, 3, 1, (p) => {
    expect(p.drawLayer("map", 0, 0)).toBe(false);
    p.beginLayer("map", 0, 0, W, H);
    p.endLayer();
  });
  s.resize({ width: W, height: H, density: 2 });
  frame(s, 4, 2, (p) => {
    expect(p.drawLayer("map", 0, 0)).toBe(false);
  });
  s.dispose();
});

test("layers refuse what they cannot be: nesting, clear inside, a rotated or resampled draw", () => {
  const s = kitSurface(1);
  frame(s, 1, 1, (p) => {
    p.beginLayer("a", 0, 0, W, H);
    expect(() => p.beginLayer("b", 0, 0, W, H)).toThrow(/do not nest/);
    expect(() => {
      p.clear();
    }).toThrow(/clear is refused/);
    p.endLayer();
    p.save();
    p.scale(2);
    expect(() => p.drawLayer("a", 0, 0)).toThrow(/scale/);
    p.restore();
    p.rotate(10);
    expect(() => p.beginLayer("c", 0, 0, W, H)).toThrow(/rotates nor skews/);
  });
  s.dispose();
});

for (const density of [1, 2, 1.5]) {
  test(`a command stream replays a layer onto the same pixels (density ${String(density)})`, () => {
    const metrics = kitSurface(1);
    const pictures: DrawingPicture[] = [];
    const commands = new CommandSurface(
      { width: W, height: H, density },
      appearance,
      metrics,
      (pic) => {
        pictures.push(pic);
      },
    );
    const direct = kitSurface(density);
    const directLayered = kitSurface(density);
    const replayed = kitSurface(density);
    registerSurface(2, commands);
    const p1 = makePainter(2, 1, W, H, density);
    p1.save();
    p1.translate(0.3, 0.7);
    p1.beginLayer("map", -40, -30, W + 80, H + 60);
    scene(p1);
    p1.endLayer();
    p1.restore();
    commands.flush();
    const sx = 0.3 + Math.round(7.25 * density) / density;
    const sy = 0.7 + Math.round(-3.6 * density) / density;
    const p2 = makePainter(2, 2, W, H, density);
    p2.drawRect(0, 0, 4, 4, new Paint().color(Color.hex("#000000")));
    expect(p2.drawLayer("map", sx, sy)).toBe(true);
    commands.flush();
    unregisterSurface(2);
    expect(pictures).toHaveLength(2);
    const pic1 = pictures[0];
    const pic2 = pictures[1];
    if (!pic1 || !pic2) throw new Error("expected two pictures");
    // Frame 2 blits the cached layer rather than inlining frame 1's paths.
    expect(pic2.picture.some((c) => c.op === "drawLayer")).toBe(true);
    expect(pic2.picture.filter((c) => c.op === "drawPath")).toHaveLength(0);
    const got = (() => {
      replayPicture(replayed.begin(1), pic1.picture);
      replayed.flush();
      replayPicture(replayed.begin(2), pic2.picture);
      replayed.flush();
      return replayed.snapshot()?.slice();
    })();
    frame(directLayered, 1, density, (p) => {
      p.save();
      p.translate(0.3, 0.7);
      p.beginLayer("map", -40, -30, W + 80, H + 60);
      scene(p);
      p.endLayer();
      p.restore();
    });
    const wantLayered = frame(directLayered, 2, density, (p) => {
      p.drawRect(0, 0, 4, 4, new Paint().color(Color.hex("#000000")));
      expect(p.drawLayer("map", sx, sy)).toBe(true);
    });
    const want = frame(direct, 1, density, (p) => {
      p.drawRect(0, 0, 4, 4, new Paint().color(Color.hex("#000000")));
      p.save();
      p.translate(sx, sy);
      scene(p);
      p.restore();
    });
    if (!got) throw new Error("no pixels");
    expect(differing(got, wantLayered)).toBe(0);
    expect(differing(got, want)).toBeLessThanOrEqual(FLOAT_SLACK);
    expect(maxDelta(got, want)).toBeLessThanOrEqual(6);
    commands.dispose();
    direct.dispose();
    directLayered.dispose();
    replayed.dispose();
  });
}

test("CommandSurface.replayLast reconstructs prior layers onto a cold surface", () => {
  const metrics = kitSurface(1);
  const commands = new CommandSurface(
    { width: W, height: H, density: 1 },
    appearance,
    metrics,
    () => {},
  );
  const direct = kitSurface(1);
  const cold = kitSurface(1);
  registerSurface(2, commands);
  const p1 = makePainter(2, 1, W, H, 1);
  p1.beginLayer("map", -40, -30, W + 80, H + 60);
  scene(p1);
  p1.endLayer();
  commands.flush();
  const p2 = makePainter(2, 2, W, H, 1);
  p2.drawRect(0, 0, 6, 6, new Paint().color(Color.hex("#000000")));
  expect(p2.drawLayer("map", 5, -3)).toBe(true);
  commands.flush();
  unregisterSurface(2);
  commands.replayLast(cold);
  cold.flush();
  const got = cold.snapshot()?.slice();
  const want = frame(direct, 1, 1, (p) => {
    p.drawRect(0, 0, 6, 6, new Paint().color(Color.hex("#000000")));
    p.save();
    p.translate(5, -3);
    scene(p);
    p.restore();
  });
  if (!got) throw new Error("no pixels");
  expect(differing(got, want)).toBeLessThanOrEqual(FLOAT_SLACK);
  expect(maxDelta(got, want)).toBeLessThanOrEqual(4);
  commands.dispose();
  direct.dispose();
  cold.dispose();
});

test("drawLayerScaled resamples an offscreen layer cleanly across direct and command surfaces", () => {
  const base = new TransformStack();
  base.reset([2, 0, 0, 2, 0, 0]);
  const g = layerGeometry(base.current, 10, 20, 30, 40);
  const scaled = new TransformStack();
  scaled.reset([2, 0, 0, 2, 0, 0]);
  scaled.translate(5, -4);
  scaled.scale(1.5, 1.5);
  expect(layerScaledPlacement(g, scaled.current, 0, 0)).toEqual({
    x: 2 * (5 + 1.5 * 10),
    y: 2 * (-4 + 1.5 * 20),
    width: 1.5 * 30 * 2,
    height: 1.5 * 40 * 2,
  });

  const s = kitSurface(1);
  frame(s, 1, 1, (p) => {
    p.beginLayer("box", 0, 0, 40, 40);
    p.drawRect(4, 4, 20, 20, new Paint().color(Color.hex("#d04020")));
    p.endLayer();
  });
  // Direct scaled draw places the 2x-scaled rect inside [30..70, 20..60].
  const directPx = frame(s, 2, 1, (p) => {
    p.save();
    p.translate(22, 12);
    p.scale(2, 2);
    expect(p.drawLayerScaled("box", 0, 0)).toBe(true);
    expect(() => p.drawLayer("box", 0, 0)).toThrow(/scale/);
    p.restore();

    p.save();
    p.rotate(10);
    expect(() => p.drawLayerScaled("box", 0, 0)).toThrow(/rotates nor skews/);
    p.restore();

    p.save();
    p.scale(-1, 1);
    expect(() => p.drawLayerScaled("box", 0, 0)).toThrow(/positive scale/);
    p.restore();
  });
  const pxAt = (buf: Uint8Array, x: number, y: number) => {
    const i = (y * W + x) * 4;
    return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]];
  };
  // At (40, 30), source (9, 9) -> inside [4..24, 4..24] so red.
  expect(pxAt(directPx, 40, 30)).toEqual([208, 64, 32, 255]);
  // At (25, 30), source (1.5, 9) -> outside [4..24] so transparent.
  expect(pxAt(directPx, 25, 30)).toEqual([0, 0, 0, 0]);

  // Dropping, theme change, or resize returns false for drawLayerScaled.
  frame(s, 3, 1, (p) => {
    p.dropLayer("box");
    expect(p.drawLayerScaled("box", 0, 0)).toBe(false);
    p.beginLayer("box", 0, 0, 40, 40);
    p.drawRect(4, 4, 20, 20, new Paint().color(Color.hex("#d04020")));
    p.endLayer();
  });
  s.appearance({ colorScheme: "dark", palette: themePalette("dark") });
  frame(s, 4, 1, (p) => {
    expect(p.drawLayerScaled("box", 0, 0)).toBe(false);
    p.beginLayer("box", 0, 0, 40, 40);
    p.drawRect(4, 4, 20, 20, new Paint().color(Color.hex("#d04020")));
    p.endLayer();
  });
  s.resize({ width: W, height: H, density: 2 });
  frame(s, 5, 2, (p) => {
    expect(p.drawLayerScaled("box", 0, 0)).toBe(false);
  });
  s.dispose();

  // CommandSurface replays drawLayerScaled onto a KitSurface.
  const metrics = kitSurface(1);
  const pics: DrawingPicture[] = [];
  const commands = new CommandSurface(
    { width: W, height: H, density: 1 },
    appearance,
    metrics,
    (pic) => {
      pics.push(pic);
    },
  );
  const target = kitSurface(1);
  registerSurface(2, commands);
  const c1 = makePainter(2, 1, W, H, 1);
  c1.beginLayer("box", 0, 0, 40, 40);
  c1.drawRect(4, 4, 20, 20, new Paint().color(Color.hex("#2060d0")));
  c1.endLayer();
  commands.flush();
  const c2 = makePainter(2, 2, W, H, 1);
  c2.save();
  c2.translate(22, 12);
  c2.scale(2, 2);
  expect(c2.drawLayerScaled("box", 0, 0)).toBe(true);
  c2.restore();
  commands.flush();
  unregisterSurface(2);
  const [p1Pic, p2Pic] = pics;
  if (!p1Pic || !p2Pic) throw new Error("expected two scaled pictures");
  expect(p2Pic.picture.some((c) => c.op === "drawLayerScaled")).toBe(true);
  replayPicture(target.begin(1), p1Pic.picture);
  target.flush();
  replayPicture(target.begin(2), p2Pic.picture);
  target.flush();
  const cmdPx = target.snapshot();
  if (!cmdPx) throw new Error("no pixels");
  expect(pxAt(cmdPx, 40, 30)).toEqual([32, 96, 208, 255]);
  expect(pxAt(cmdPx, 25, 30)).toEqual([0, 0, 0, 0]);
  commands.dispose();
  target.dispose();
});

test("SkiaDrawingSurface keeps its path cache warm across layer blit frames", () => {
  const s = kitSurface(1);
  interface PathBuilderCtor {
    readonly prototype: { detach: (this: unknown) => unknown };
  }
  const builderProto = (kit as unknown as { readonly PathBuilder: PathBuilderCtor }).PathBuilder
    .prototype;
  const detachSpy = spyOn(builderProto, "detach");
  try {
    const paths = Array.from({ length: 320 }, (_, i) =>
      new Path().moveTo(1, 1 + (i % 40)).lineTo(10 + (i % 50), 2 + (i % 40)),
    );
    const paint = new Paint().stroke(1).color(Color.hex("#203040"));
    // Frame 1 populates a layer with 320 cached paths (> PATH_CACHE_MIN = 256).
    frame(s, 1, 1, (p) => {
      p.beginLayer("map", 0, 0, W, H);
      for (const path of paths) p.drawPath(path, paint);
      p.endLayer();
    });
    expect(detachSpy).toHaveBeenCalledTimes(320);

    // Frames 2-4 only blit the layer plus 1 extra path each: cache stays warm.
    for (let f = 2; f <= 4; f++) {
      detachSpy.mockClear();
      const extra = new Path().moveTo(2, 2).lineTo(20, 20 + f);
      frame(s, f, 1, (p) => {
        expect(p.drawLayer("map", 0, 0)).toBe(true);
        p.drawPath(extra, paint);
      });
      expect(detachSpy).toHaveBeenCalledTimes(1);
    }

    // Frame 5 redraws the original 320 paths without rebuilding any of them.
    detachSpy.mockClear();
    frame(s, 5, 1, (p) => {
      p.beginLayer("map", 0, 0, W, H);
      for (const path of paths) p.drawPath(path, paint);
      p.endLayer();
    });
    expect(detachSpy).toHaveBeenCalledTimes(0);
  } finally {
    detachSpy.mockRestore();
    s.dispose();
  }
});

test("the geometry is whole device pixels; a placement moves by whole device pixels", () => {
  const t = new TransformStack();
  t.reset([2, 0, 0, 2, 0, 0]);
  t.translate(0.3, 0.3);
  const g = layerGeometry(t.current, -10.2, 5, 20.1, 10);
  expect([g.x, g.y, g.width, g.height]).toEqual([-20, 10, 41, 21]);
  const base = new TransformStack();
  base.reset([2, 0, 0, 2, 0, 0]);
  // Drawn at the base, moved by the recorded translation plus 0.3 px: the
  // move rounds to 1 device pixel at density 2 (0.3 × 2 = 0.6).
  expect(layerPlacement(g, base.current, 0.3 + 0.3, 0.3)).toEqual({ x: -19, y: 10 });
  expect(() => layerGeometry(t.current, 0, 0, 9000, 10)).toThrow(/too big/);
});
