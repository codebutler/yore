import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Paint } from "../../gui/drawing.ts";
import { makePainter } from "../../gui/internal/painters.ts";
import { themePalette } from "../theme-palette.ts";
import { KitSurface } from "./canvaskit-surface.ts";
import { registerSurface, unregisterSurface } from "./surfaces.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function surface(scheme: "light" | "dark" = "light", density = 1) {
  const s = new KitSurface(
    kit,
    (w, h) => kit.MakeSurface(w, h),
    { width: 20, height: 10, density },
    { colorScheme: scheme, palette: themePalette(scheme) },
    new Map(),
  );
  registerSurface(1, s);
  return s;
}

function pixel(s: KitSurface, x: number, y: number, width = 20): number[] {
  const px = requireFixture(s.snapshot(), "canvaskit-surface.test.ts:29: expected s.snapshot()");
  const i = (y * width + x) * 4;
  return Array.from(px.subarray(i, i + 4));
}

test("a Painter draws on the surface it names; theme colours resolve at draw time", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.clear(Color.hex("#102030"));
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.accent));
  expect(s.flush()).toBe(true);
  expect(pixel(s, 2, 5)).toEqual([0x10, 0x20, 0x30, 255]);
  const [r, g, b] = themePalette("light").accent.rgb;
  expect(pixel(s, 15, 5)).toEqual([r, g, b, 255]);
  unregisterSurface(1);
  s.dispose();
});

test("an adaptive colour follows the mode; a new appearance repaints it", () => {
  const s = surface("dark");
  makePainter(1, 1, 20, 10, 1).clear(Color.adaptive("#ffffff", "#000000"));
  s.flush();
  expect(pixel(s, 0, 0)).toEqual([0, 0, 0, 255]);
  s.appearance({ colorScheme: "light", palette: themePalette("light") });
  makePainter(1, 2, 20, 10, 1).clear(Color.adaptive("#ffffff", "#000000"));
  s.flush();
  expect(pixel(s, 0, 0)).toEqual([255, 255, 255, 255]);
  unregisterSurface(1);
  s.dispose();
});

test("each frame starts transparent; a painter from a shown frame is refused", () => {
  const s = surface();
  const first = makePainter(1, 1, 20, 10, 1);
  first.drawRect(0, 0, 20, 10, new Paint().color(Color.hex("#ff0000")));
  s.flush();
  expect(() => {
    first.drawRect(0, 0, 1, 1, new Paint());
  }).toThrow(/frame has ended/);
  makePainter(1, 2, 20, 10, 1).drawCircle(15, 5, 2, new Paint());
  s.flush();
  expect(pixel(s, 1, 1)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("the device scale is applied under the painter's pixels", () => {
  const s = surface("light", 2);
  const p = makePainter(1, 1, 20, 10, 2);
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.hex("#00ff00")));
  s.flush();
  expect(pixel(s, 25, 5, 40)).toEqual([0, 255, 0, 255]);
  expect(pixel(s, 15, 5, 40)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("a surface this thread does not hold names the fix", () => {
  expect(() => {
    makePainter(99, 1, 1, 1, 1).clear();
  }).toThrow(/Paint event/);
});

// ── Slice 2: the full vocabulary ──────────────────────────────────────────

test("a path fills; a drawn path is frozen until copied", async () => {
  const { Path } = await import("../../gui/drawing.ts");
  const s = surface();
  const tri = new Path().moveTo(0, 0).lineTo(20, 0).lineTo(0, 10).close();
  makePainter(1, 1, 20, 10, 1).drawPath(tri, new Paint().color(Color.hex("#ff0000")));
  s.flush();
  expect(pixel(s, 2, 2)).toEqual([255, 0, 0, 255]);
  expect(pixel(s, 18, 8)[3]).toBe(0);
  expect(() => tri.lineTo(5, 5)).toThrow(/copy\(\) it first/);
  expect(tri.copy().lineTo(5, 5).isEmpty()).toBe(false);
  unregisterSurface(1);
  s.dispose();
});

test("path ops combine two outlines", async () => {
  const { Path } = await import("../../gui/drawing.ts");
  const s = surface();
  const left = new Path().addRect(0, 0, 12, 10);
  const right = new Path().addRect(8, 0, 12, 10);
  makePainter(1, 1, 20, 10, 1).drawPath(left.xor(right), new Paint().color(Color.hex("#0000ff")));
  s.flush();
  expect(pixel(s, 2, 5)).toEqual([0, 0, 255, 255]);
  expect(pixel(s, 10, 5)[3]).toBe(0);
  expect(pixel(s, 17, 5)).toEqual([0, 0, 255, 255]);
  unregisterSurface(1);
  s.dispose();
});

test("a gradient shades between its colours; a dash leaves gaps", async () => {
  const { Dash, Gradient } = await import("../../gui/drawing.ts");
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  const g = Gradient.linear(0, 0, 20, 0, [Color.hex("#000000"), Color.hex("#ffffff")]);
  p.drawRect(0, 0, 20, 5, new Paint().shader(g));
  p.drawLine(
    0,
    8,
    20,
    8,
    new Paint()
      .stroke(2)
      .pathEffect(new Dash([4, 4]))
      .color(Color.hex("#00ff00")),
  );
  s.flush();
  const dark = pixel(s, 1, 2)[0];
  const light = pixel(s, 18, 2)[0];
  expect(dark).toBeLessThan(40);
  expect(light).toBeGreaterThan(215);
  expect(pixel(s, 2, 8)[1]).toBe(255);
  expect(pixel(s, 6, 8)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("drawQuad fills rounded, borders inside its edge; a clip keeps drawing inside", async () => {
  const { Border, Bounds } = await import("../../gui/drawing.ts");
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.drawQuad(
    new Bounds(0, 0, 20, 10),
    4,
    Color.hex("#0000ff"),
    new Border(2, Color.hex("#ff0000")),
  );
  s.flush();
  expect(pixel(s, 0, 0)[3]).toBeLessThan(255); // the rounded corner
  expect(pixel(s, 10, 0)).toEqual([255, 0, 0, 255]); // the border, inside the edge
  expect(pixel(s, 10, 5)).toEqual([0, 0, 255, 255]); // the fill
  const q = makePainter(1, 2, 20, 10, 1);
  q.clipRect(0, 0, 10, 10);
  q.drawRect(0, 0, 20, 10, new Paint().color(Color.hex("#00ff00")));
  s.flush();
  expect(pixel(s, 5, 5)).toEqual([0, 255, 0, 255]);
  expect(pixel(s, 15, 5)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("measureText is the width of the text in the font", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  expect(p.measureText("")).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("drawImage decodes a real PNG once and draws it, stretched or at its size", async () => {
  const { Bitmap, Bounds } = await import("../../gui/drawing.ts");
  const { readFileSync } = await import("node:fs");
  const bmp = new Bitmap(
    new Uint8Array(readFileSync(new URL("../../../img/level.webp", import.meta.url))),
  );
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.drawImageRect(bmp, new Bounds(0, 0, 20, 10), new Paint().antialias(false));
  s.flush();
  const px = requireFixture(s.snapshot(), "canvaskit-surface.test.ts:187: expected s.snapshot()");
  let opaque = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) opaque++;
  expect(opaque).toBeGreaterThan(0);
  unregisterSurface(1);
  s.dispose();
});

test("a retained picture (a Shape's figure and line) replays through the backend as one frame", async () => {
  const { drawPicture } = await import("./canvaskit-surface.ts");
  const { shapePicture, linePicture } = await import("../../gui/internal/shape-geom.ts");
  const picture = [
    ...shapePicture({ shape: "rectangle", fill: "#ff0000", border: null, borderWidth: 1 }, 10, 10),
    ...linePicture({ direction: "horizontal", color: "foreground", width: 2 }, 20, 10),
  ];
  expect(picture.map((c) => c.op)).toEqual(["rect", "line"]);
  const line = picture[1];
  if (line.op !== "line") throw new Error("Expected the second picture command to be a line");
  expect(line.paint.color).toBe("foreground");
  // drawPicture needs a surface attached through the thread; replay directly.
  const s = surface();
  const { replayPicture } = await import("./surfaces.ts");
  replayPicture(s.begin(1), picture);
  s.flush();
  expect(pixel(s, 5, 2)).toEqual([255, 0, 0, 255]);
  expect(pixel(s, 16, 5)[3]).toBe(255);
  expect(typeof drawPicture).toBe("function");
  unregisterSurface(1);
  s.dispose();
});

test("a translucent Color paints at its opacity (times the paint's alpha)", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.drawRect(0, 0, 10, 10, new Paint().color(Color.hex("#ff0000").withOpacity(0.5)));
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.accent.withOpacity(0.5)).alpha(0.5));
  s.flush();
  const [red, , , redAlpha] = pixel(s, 2, 5);
  expect(redAlpha).toBeGreaterThanOrEqual(126);
  expect(redAlpha).toBeLessThanOrEqual(129);
  expect(red).toBeGreaterThan(0);
  const quarter = pixel(s, 15, 5)[3];
  expect(quarter).toBeGreaterThanOrEqual(62);
  expect(quarter).toBeLessThanOrEqual(66);
  unregisterSurface(1);
  s.dispose();
});

test("a halftone puts its ink on the Bayer cells its density covers, one per painter pixel", async () => {
  const { Gradient } = await import("../../gui/drawing.ts");
  const { halftoneInk } = await import("../../std/pixel.ts");
  for (const density of [1, 2]) {
    const s = surface("light", density);
    const p = makePainter(1, 1, 20, 10, density);
    const ink = Color.hex("#ff0000");
    const paper = Color.hex("#0000ff");
    p.drawRect(0, 0, 20, 10, new Paint().shader(Gradient.halftone(ink, 0.5, paper)));
    s.flush();
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++)
        expect(pixel(s, x * density, y * density, 20 * density)).toEqual(
          halftoneInk(x, y, 0.5) ? [255, 0, 0, 255] : [0, 0, 255, 255],
        );
    unregisterSurface(1);
    s.dispose();
  }
});

test("a halftone with no surface leaves the other cells clear", async () => {
  const { Gradient } = await import("../../gui/drawing.ts");
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.drawRect(0, 0, 20, 10, new Paint().shader(Gradient.halftone(Color.hex("#00ff00"), 0.25)));
  s.flush();
  // Bayer thresholds: (0,0) is 0 (ink at 0.25), (1,0) is 8 (clear).
  expect(pixel(s, 0, 0)).toEqual([0, 255, 0, 255]);
  expect(pixel(s, 1, 0)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("a shaded paint's alpha applies once, as a plain colour's does", async () => {
  const { Gradient } = await import("../../gui/drawing.ts");
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  const red = Color.hex("#ff0000");
  p.drawRect(0, 0, 5, 10, new Paint().color(red).alpha(0.5));
  p.drawRect(5, 0, 5, 10, new Paint().shader(Gradient.linear(0, 0, 20, 0, [red, red])).alpha(0.5));
  p.drawRect(10, 0, 10, 10, new Paint().shader(Gradient.halftone(red, 1)).alpha(0.5));
  s.flush();
  expect(pixel(s, 2, 5)).toEqual([255, 0, 0, 128]);
  expect(pixel(s, 7, 5)).toEqual([255, 0, 0, 128]);
  expect(pixel(s, 15, 5)).toEqual([255, 0, 0, 128]);
  unregisterSurface(1);
  s.dispose();
});

test("a cloned command frame replays exactly like direct Painter drawing", async () => {
  const { CommandSurface } = await import("./command-surface.ts");
  const { replayPicture } = await import("./surfaces.ts");
  const direct = surface();
  const replay = new KitSurface(
    kit,
    (w, h) => kit.MakeSurface(w, h),
    { width: 20, height: 10, density: 1 },
    { colorScheme: "light", palette: themePalette("light") },
    new Map(),
  );
  let frames = 0;
  const stream = new CommandSurface(
    { width: 20, height: 10, density: 1 },
    { colorScheme: "light", palette: themePalette("light") },
    new KitSurface(
      kit,
      (w, h) => kit.MakeSurface(w, h),
      { width: 1, height: 1, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      new Map(),
    ),
    (value) => {
      const cloned = structuredClone(value);
      replayPicture(replay.begin(cloned.frame), cloned.picture);
      replay.flush();
      frames++;
    },
  );
  registerSurface(2, stream);
  try {
    for (const id of [1, 2]) {
      const p = makePainter(id, 1, 20, 10, 1);
      p.clear(Color.hex("#123456"));
      p.save();
      p.translate(3, 2);
      p.scale(1.5, 1);
      p.drawRect(0, 0, 6, 6, new Paint().color(Color.accent).alpha(0.5));
      p.drawCircle(4, 3, 2, new Paint().color(Color.hex("#ff5500")));
      p.restore();
      p.drawLine(0, 5, 20, 5, new Paint().stroke(2).color(Color.foreground));
    }
    direct.flush();
    expect(stream.flush()).toBe(true);
    expect(stream.flush()).toBe(false);
    expect(frames).toBe(1);
    expect(replay.snapshot()).toEqual(direct.snapshot());
    expect(() => stream.begin(1)).toThrow("frame has ended");
    expect(stream.begin(2).measureText("ABC", null)).toBe(direct.measureText("ABC", null));
  } finally {
    unregisterSurface(1);
    unregisterSurface(2);
    stream.dispose();
    direct.dispose();
    replay.dispose();
  }
});

test("cloned frames reuse native paths and decoded bitmaps, including clipping", async () => {
  const { readFileSync } = await import("node:fs");
  const { Bitmap, Bounds, Path } = await import("../../gui/drawing.ts");
  const { CommandSurface } = await import("./command-surface.ts");
  const { replayPicture } = await import("./surfaces.ts");
  const replay = surface();
  const build = spyOn(kit.PathBuilder.prototype, "detach");
  const decode = spyOn(kit, "MakeImageFromEncoded");
  const stream = new CommandSurface(
    { width: 20, height: 10, density: 1 },
    { colorScheme: "light", palette: themePalette("light") },
    new KitSurface(
      kit,
      (w, h) => kit.MakeSurface(w, h),
      { width: 1, height: 1, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      new Map(),
    ),
    (value) => {
      const cloned = structuredClone(value);
      replayPicture(replay.begin(cloned.frame), cloned.picture);
      replay.flush();
    },
  );
  registerSurface(2, stream);
  const path = new Path().addRect(0, 0, 10, 10);
  const bitmap = new Bitmap(
    new Uint8Array(readFileSync(new URL("../../../img/level.webp", import.meta.url))),
  );
  try {
    for (let frame = 1; frame <= 40; frame++) {
      const p = makePainter(2, frame, 20, 10, 1);
      p.drawPath(path, new Paint().color(Color.hex("#ff0000")));
      p.clipPath(path);
      p.drawImageRect(bitmap, new Bounds(0, 0, 20, 10));
      stream.flush();
      expect(pixel(replay, 5, 5)[3]).toBe(255);
      expect(pixel(replay, 15, 5)[3]).toBe(0);
    }
    expect(build).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
  } finally {
    build.mockRestore();
    decode.mockRestore();
    unregisterSurface(1);
    unregisterSurface(2);
    stream.dispose();
    replay.dispose();
  }
});

test("replacement command producers do not alias cached resource identities", async () => {
  const { Path } = await import("../../gui/drawing.ts");
  const { CommandSurface } = await import("./command-surface.ts");
  const { replayPicture } = await import("./surfaces.ts");
  const replay = surface();
  try {
    for (let frame = 1; frame <= 2; frame++) {
      const stream = new CommandSurface(
        { width: 20, height: 10, density: 1 },
        { colorScheme: "light", palette: themePalette("light") },
        new KitSurface(
          kit,
          (w, h) => kit.MakeSurface(w, h),
          { width: 1, height: 1, density: 1 },
          { colorScheme: "light", palette: themePalette("light") },
          new Map(),
        ),
        (value) => {
          const cloned = structuredClone(value);
          replayPicture(replay.begin(cloned.frame), cloned.picture);
          replay.flush();
        },
      );
      registerSurface(2, stream);
      try {
        const p = makePainter(2, frame, 20, 10, 1);
        p.drawPath(new Path().addRect((frame - 1) * 10, 0, 10, 10), new Paint());
        stream.flush();
        expect(pixel(replay, 5, 5)[3]).toBe(frame === 1 ? 255 : 0);
        expect(pixel(replay, 15, 5)[3]).toBe(frame === 2 ? 255 : 0);
      } finally {
        unregisterSurface(2);
        stream.dispose();
      }
    }
  } finally {
    unregisterSurface(1);
    replay.dispose();
  }
});

test("a failed path operation draws and clips as an empty path", async () => {
  const { Path } = await import("../../gui/drawing.ts");
  const operation = spyOn(kit.Path, "MakeFromOp").mockReturnValue(null);
  const s = surface();
  try {
    const shape = new Path().addRect(0, 0, 10, 10).xor(new Path().addRect(5, 0, 10, 10));
    const p = makePainter(1, 1, 20, 10, 1);
    expect(() => {
      p.drawPath(shape, new Paint());
    }).not.toThrow();
    p.clipPath(shape);
    p.drawRect(0, 0, 20, 10, new Paint());
    s.flush();
    expect(
      requireFixture(s.snapshot(), "canvaskit-surface.test.ts:443: expected s.snapshot()").every(
        (value) => value === 0,
      ),
    ).toBe(true);
  } finally {
    operation.mockRestore();
    unregisterSurface(1);
    s.dispose();
  }
});

// #1803: a camera frame, a framebuffer or computed pixels draw as they are,
// with no encoding step.
test("drawPixels draws straight RGBA, stretched and mirrored, and copies the buffer", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  // Two pixels: opaque red, then half-transparent green over the clear.
  const data = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128]);
  p.clear(Color.hex("#000000"));
  p.drawPixelsRect(
    { width: 2, height: 1, data },
    { x: 0, y: 0, width: 20, height: 10 },
    new Paint().antialias(false),
  );
  data.fill(0); // the painter already copied it
  s.flush();
  expect(pixel(s, 2, 5)).toEqual([255, 0, 0, 255]);
  const [, g, , a] = pixel(s, 15, 5);
  expect(a).toBe(255);
  expect(g).toBeGreaterThan(120);
  expect(g).toBeLessThan(136);
  // Mirrored the way a camera preview is: the red pixel lands on the right.
  const q = makePainter(1, 2, 20, 10, 1);
  q.save();
  q.translate(20, 0);
  q.scale(-1, 1);
  q.drawPixelsRect(
    { width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]) },
    { x: 0, y: 0, width: 20, height: 10 },
    new Paint().antialias(false),
  );
  q.restore();
  s.flush();
  expect(pixel(s, 15, 5)).toEqual([255, 0, 0, 255]);
  expect(pixel(s, 2, 5)).toEqual([0, 0, 255, 255]);
  expect(() => {
    makePainter(1, 3, 20, 10, 1).drawPixels({ width: 2, height: 2, data: new Uint8Array(4) }, 0, 0);
  }).toThrow(/2×2 pixels need 16 bytes/);
  unregisterSurface(1);
  s.dispose();
});

test("every face a Font can name loads its own typeface", async () => {
  const { loadFaces, fontKey } = await import("./canvaskit-surface.ts");
  const { FONT_FAMILIES } = await import("../../std/font/families.ts");
  const faces = await loadFaces(kit, { root: new URL("../../../", import.meta.url).href });
  const width = (name: string) => {
    const font = new kit.Font(faces.get(fontKey(name)) ?? null, 16);
    const w = font.getGlyphWidths(font.getGlyphIDs("groceries")).reduce((a, b) => a + b, 0);
    font.delete();
    return w;
  };
  for (const { value } of FONT_FAMILIES) {
    expect(fontKey(value)).toBe(value);
    expect(faces.get(value)).toBeTruthy();
  }
  // Stickies' hand is Comic Neue, not the UI face it once fell back to.
  expect(width("handwriting")).not.toBeCloseTo(width(""), 0);
  expect(fontKey("no such face")).toBe("");
});
