import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { VectorCanvas } from "../../gui/internal/widgets/vector-canvas.ts";
import { resolveThemeColor, themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaVectorCanvasPainter, dashIntervals } from "./skia-vector-canvas.ts";
import { formatSkiaDegradation, type SkiaDegradation } from "./skia-capability-admission.ts";
import type { ThemeColor } from "./types.ts";
import type {
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
} from "./vector-canvas-contract.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const vt323 = () =>
  new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer;

const palette = themePalette("light");
const color = (value: ThemeColor) => {
  const { rgb, opacity } = resolveThemeColor(value, palette, palette.foreground, "light");
  return kit.Color(rgb[0], rgb[1], rgb[2], opacity);
};

/** The fixture scene vector-canvas-svg.test.ts holds the SVG export to. */
function scene(): VectorCanvasState {
  const revive = (value: unknown, key = ""): unknown => {
    if (key === "color" && typeof value === "string") return Color.parse(value);
    if (Array.isArray(value)) return value.map((item) => revive(item));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v, k)]));
    return value;
  };
  return revive(JSON.parse(fixture("vector-canvas-scene.json").toString())) as VectorCanvasState;
}

function pixels(png: Uint8Array) {
  const image = requireFixture(
    kit.MakeImageFromEncoded(png),
    "skia-vector-canvas.test.ts:47: expected kit.MakeImageFromEncoded(png)",
  );
  try {
    const width = image.width();
    const height = image.height();
    const data = image.readPixels(0, 0, {
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    }) as Uint8Array;
    return {
      width,
      height,
      at: (x: number, y: number) =>
        Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)),
      data,
    };
  } finally {
    image.delete();
  }
}

/** A draw no text of which should fail. */
const fail = (error: unknown) => {
  throw error;
};
const near = (actual: number[], expected: number[], tolerance = 3) =>
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);

test("Skia's PNG of the fixture scene matches the DOM renderer's", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const skia = pixels(painter.rasterize(scene(), 1, undefined, fail));
    // fixtures/vector-canvas-export.png is origin/main's DOM exportPng() of
    // the same scene (Chrome rasterizing the SVG export).
    const dom = pixels(fixture("vector-canvas-export.png"));
    expect([skia.width, skia.height]).toEqual([dom.width, dom.height]);

    // Solid fills, fixed and theme colours (premultiplied-equal to the DOM's).
    expect(near(skia.at(130, 20), dom.at(130, 20))).toBe(true); // the accent rectangle
    expect(near(skia.at(150, 30), [40, 70, 140, 255])).toBe(true);
    expect(near(skia.at(230, 30), dom.at(230, 30))).toBe(true); // translucent red
    // Effects: shadows, glows and a group's blur and colour adjustment land
    // where the DOM's do; their colours differ a little (linearRGB).
    for (const [x, y] of [
      [62, 139],
      [62, 142],
      [18, 110],
      [255, 205],
      [265, 212],
    ] as const)
      expect(Math.abs(skia.at(x, y)[3] - dom.at(x, y)[3])).toBeLessThanOrEqual(3);
    expect(near(skia.at(260, 210), dom.at(260, 210))).toBe(true);
    expect(near(skia.at(20, 185), [34, 34, 34, 255])).toBe(true); // ring, filled
    expect(skia.at(45, 185)[3]).toBe(0); // ring, its even-odd hole
    // Gradients: the radial centre is white, its rim the stop colour.
    expect(near(skia.at(160, 110), dom.at(160, 110), 6)).toBe(true);
    expect(near(skia.at(60, 110), dom.at(60, 110), 12)).toBe(true);
    // An outside stroke sits outside the circle, an inside one inside the path.
    expect(near(skia.at(160, 78), dom.at(160, 78), 40)).toBe(true);
    expect(near(skia.at(160, 83), dom.at(160, 83), 12)).toBe(true);
    expect(near(skia.at(250, 100), dom.at(250, 100), 12)).toBe(true);

    // Overall: the mean difference stays small. What differs is antialiasing,
    // glyphs (the DOM draws Georgia; the test host has only VT323) and SVG
    // filters, which Chrome computes in linearRGB.
    let total = 0;
    for (let index = 0; index < dom.data.length; index++)
      total += Math.abs(skia.data[index] - dom.data[index]);
    const mean = total / dom.data.length;
    expect(mean).toBeLessThan(3);
  } finally {
    painter.dispose();
    text.dispose();
  }
});

test("a region exports at its own scale; an even dash list is kept and an odd one repeated", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const crop = pixels(
      painter.rasterize(scene(), 2, { x: 130, y: 12, width: 60, height: 40 }, fail),
    );
    expect([crop.width, crop.height]).toEqual([120, 80]);
    expect(near(crop.at(60, 40), [40, 70, 140, 255])).toBe(true);
  } finally {
    painter.dispose();
    text.dispose();
  }
  expect(dashIntervals([4, 2])).toEqual([4, 2]);
  expect(dashIntervals([5, 3, 2])).toEqual([5, 3, 2, 5, 3, 2]);
  expect(dashIntervals([0, 0])).toBeNull();
  expect(dashIntervals([4, -1])).toBeNull();
});

test("text measures as the DOM's getBBox does", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const measured = painter.measure(
      {
        width: 300,
        height: 100,
        overlay: [],
        content: [
          {
            kind: "text",
            key: "t",
            x: 44,
            y: 157,
            value: "Hello Burst",
            fontFamily: "VT323, monospace",
            fontSize: 18,
            fontWeight: 400,
          },
        ],
      },
      "t",
    );
    // The DOM's getBBox of the same text: x 44, width 79.2, height 18 (since
    // the stage stopped passing the desktop's letter spacing to its text).
    const expectedWidth: unknown = expect.closeTo(79.2, 1);
    expect(measured).toEqual({ x: 44, y: 161, width: expectedWidth, height: 18 });
  } finally {
    painter.dispose();
    text.dispose();
  }
});

function mounted(
  state: VectorCanvasState,
  options: { text?: SkiaText; degradations?: (value: SkiaDegradation) => void } = {},
) {
  const canvas = new VectorCanvas(state);
  const root = new Box().flow("column").w(120).h(80).child(canvas);
  const surface = requireFixture(
    kit.MakeSurface(120, 80),
    "skia-vector-canvas.test.ts:184: expected kit.MakeSurface(120, 80)",
  );
  const text = options.text ?? new SkiaText(kit, { ui: vt323() });
  const renderer = new SkiaWidgetRenderer("direct", undefined, options.degradations);
  const app = root.mount(renderer, {
    kit,
    surface,
    text,
    palette,
    scale: 1,
    invalidate: () => {},
    environment: {
      metrics: {
        viewportWidth: 120,
        viewportHeight: 80,
        containingWidth: 120,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  return {
    canvas,
    root,
    renderer,
    tree,
    frame() {
      root.flush();
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        const bytes = requireFixture(
          image.encodeToBytes(kit.ImageFormat.PNG),
          "skia-vector-canvas.test.ts:218: expected image.encodeToBytes(kit.ImageFormat.PNG)",
        );
        return pixels(bytes);
      } finally {
        image.delete();
      }
    },
    dispose() {
      app.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

const handleScene = (): VectorCanvasState => ({
  width: 100,
  height: 60,
  content: [
    {
      kind: "rectangle",
      key: "box",
      x: 10,
      y: 10,
      width: 40,
      height: 30,
      paint: { type: "solid", color: Color.hex("#ff0000") },
    },
  ],
  overlay: [
    {
      kind: "rectangle",
      x: 46,
      y: 36,
      width: 8,
      height: 8,
      paint: { type: "solid", color: Color.hex("#ffffff") },
      stroke: { color: Color.hex("#1e90ff"), width: 1 },
      hit: { key: "se", kind: "handle" },
    },
  ],
});

test("the widget paints its scene on the checkerboard, and the overlay above it", () => {
  const app = mounted(handleScene());
  try {
    const frame = app.frame();
    expect(frame.at(20, 20)).toEqual([255, 0, 0, 255]);
    expect(frame.at(4, 4)).toEqual([255, 255, 255, 255]); // the origin square is white
    expect(frame.at(12, 4)).toEqual([221, 221, 221, 255]); // its neighbour is grey
    expect(frame.at(50, 40)).toEqual([255, 255, 255, 255]); // the handle
    // Past the scene's edge the widget shows nothing of it (the checkerboard
    // would put a grey square here).
    expect(frame.at(105, 4)).not.toEqual([221, 221, 221, 255]);
  } finally {
    app.dispose();
  }
});

test("pointers report scene points and overlay handles, follow a drag, and double-click", () => {
  const app = mounted(handleScene());
  const samples: VectorCanvasPointerSample[] = [];
  let doubleClicks = 0;
  app.canvas
    .onVectorPointer((sample) => samples.push(sample))
    .onVectorDoubleClick(() => doubleClicks++);
  try {
    app.frame();
    app.renderer.pointer(app.tree, { type: "move", x: 20, y: 20 });
    app.renderer.pointer(app.tree, { type: "down", x: 50, y: 40 });
    app.renderer.pointer(app.tree, { type: "move", x: 118, y: 78 }); // outside the scene, still ours
    app.renderer.pointer(app.tree, { type: "up", x: 118, y: 78 });
    expect(
      samples.map((sample) => [
        sample.phase,
        sample.x,
        sample.y,
        sample.buttons,
        sample.hit?.key ?? null,
      ]),
    ).toEqual([
      ["move", 20, 20, 0, null],
      ["down", 50, 40, 1, "se"],
      ["move", 100, 60, 1, null], // clamped to the scene, as the DOM clamps
      ["up", 100, 60, 0, null],
    ]);
    // Hovering outside the scene is not the canvas's.
    app.renderer.pointer(app.tree, { type: "move", x: 110, y: 70 });
    expect(samples).toHaveLength(4);
    for (let click = 0; click < 2; click++) {
      app.renderer.pointer(app.tree, { type: "down", x: 30, y: 30 });
      app.renderer.pointer(app.tree, { type: "up", x: 30, y: 30 });
    }
    expect(doubleClicks).toBe(1);
    expect(app.canvas.measureNode("box")).toEqual({ x: 10, y: 10, width: 40, height: 30 });
  } finally {
    app.dispose();
  }
});

test("each pointer is followed on its own: a second finger does not break the first", () => {
  const app = mounted(handleScene());
  const samples: VectorCanvasPointerSample[] = [];
  app.canvas.onVectorPointer((sample) => samples.push(sample));
  try {
    app.frame();
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 20,
      y: 20,
      pointerId: 1,
      pointerType: "touch",
    });
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 60,
      y: 30,
      pointerId: 2,
      pointerType: "touch",
    });
    app.renderer.pointer(app.tree, {
      type: "move",
      x: 118,
      y: 70,
      pointerId: 1,
      pointerType: "touch",
    });
    app.renderer.pointer(app.tree, {
      type: "move",
      x: 70,
      y: 35,
      pointerId: 2,
      pointerType: "touch",
    });
    app.renderer.pointer(app.tree, {
      type: "up",
      x: 70,
      y: 35,
      pointerId: 2,
      pointerType: "touch",
    });
    app.renderer.pointer(app.tree, {
      type: "up",
      x: 118,
      y: 70,
      pointerId: 1,
      pointerType: "touch",
    });
    expect(samples.map((sample) => [sample.pointerId, sample.phase, sample.x, sample.y])).toEqual([
      [1, "down", 20, 20],
      [2, "down", 60, 30],
      [1, "move", 100, 60],
      [2, "move", 70, 35],
      [2, "up", 70, 35],
      [1, "up", 100, 60],
    ]);
  } finally {
    app.dispose();
  }
});

test("exportPng rasterizes through Skia; the text field edits through the shared session", async () => {
  const state = handleScene();
  const app = mounted(state);
  const edits: VectorCanvasTextEdit[] = [];
  app.canvas.onTextEdit((edit) => edits.push(edit));
  try {
    app.frame();
    const png = pixels(await app.canvas.exportPng());
    expect([png.width, png.height]).toEqual([100, 60]);
    expect(png.at(20, 20)).toEqual([255, 0, 0, 255]);
    expect(png.at(4, 4)[3]).toBe(0); // no checkerboard, no overlay
    expect(png.at(50, 42)[3]).toBe(0);

    app.canvas.scene({
      ...state,
      textEditor: { key: "box", value: "", x: 10, y: 10, width: 60, height: 14, fontSize: 12 },
    });
    app.frame();
    const field = app.canvas.snapshot().children[0];
    expect(field.kind).toBe("text-area");
    app.renderer.command(app.tree, { type: "focus", id: field.id, preventScroll: false });
    // Typed text arrives as the host's text input, as on the native desktop.
    expect(app.renderer.textInput({ type: "text", text: "Hi" })).toBe(true);
    // Shift+Enter breaks the line in the field; Enter ends the edit.
    app.renderer.key(app.tree, "Enter", { shift: true, alt: false, ctrl: false, meta: false });
    expect(app.renderer.textInput({ type: "text", text: "!" })).toBe(true);
    app.renderer.key(app.tree, "Enter");
    app.root.flush();
    expect(edits).toEqual([{ key: "box", text: "Hi\n!", reason: "enter" }]);
    expect(app.canvas.snapshot().children).toHaveLength(0);

    // A press elsewhere on the canvas ends the edit (a blur) and is still
    // the canvas's press.
    const samples: VectorCanvasPointerSample[] = [];
    app.canvas.onVectorPointer((sample) => samples.push(sample));
    app.canvas.scene({
      ...state,
      textEditor: { key: "box", value: "", x: 10, y: 10, width: 60, height: 14, fontSize: 12 },
    });
    app.frame();
    const second = app.canvas.snapshot().children[0];
    app.renderer.command(app.tree, { type: "focus", id: second.id, preventScroll: false });
    app.renderer.textInput({ type: "text", text: "Bye" });
    app.renderer.pointer(app.tree, { type: "down", x: 80, y: 50 });
    app.renderer.pointer(app.tree, { type: "up", x: 80, y: 50 });
    app.root.flush();
    expect(edits.at(-1)).toEqual({ key: "box", text: "Bye", reason: "blur" });
    expect(app.canvas.snapshot().children).toHaveLength(0);
    expect(samples.map((sample) => sample.phase)).toEqual(["down", "up"]);
  } finally {
    app.dispose();
  }
});

test("a line-top text measures at its own x/y, so a stored box draws back in place", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const measure = (node: VectorCanvasState["content"][number]) =>
      requireFixture(
        painter.measure(
          { width: 300, height: 200, content: [{ ...node, key: "t" }], overlay: [] },
          "t",
        ),
        'skia-vector-canvas.test.ts:437: expected painter.measure( { width: 300, height: 200, content: [{ ...node, key: "t" }], overlay: [] }, "t", )',
      );
    const node = {
      kind: "text" as const,
      x: 44,
      y: 157,
      value: "Hello Burst\ntwo lines",
      fontFamily: "VT323, monospace",
      fontSize: 18,
      alignment: "center" as const,
      verticalOrigin: "line-top" as const,
    };
    // An editor stores the measured box and draws from it (Burst: its top,
    // and its centre for centred text). Doing that again moves nothing.
    let box = measure(node);
    expect(box.y).toBe(157);
    for (let commit = 0; commit < 3; commit++) {
      const next = measure({ ...node, x: box.x + box.width / 2, y: box.y });
      expect(next).toEqual(box);
      box = next;
    }
    // The default ("em-top") puts the first baseline a font size below y:
    // VT323's ascent is 14 at 18px, so its box starts 4px lower.
    expect(measure({ ...node, verticalOrigin: undefined }).y).toBe(161);
  } finally {
    painter.dispose();
    text.dispose();
  }
});

/** Rasterize text shapes and read back what painted. */
function textPixels(nodes: VectorCanvasState["content"]) {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const png = pixels(
      painter.rasterize(
        { width: 200, height: 60, content: nodes, overlay: [] },
        1,
        undefined,
        fail,
      ),
    );
    const painted = (test: (rgba: number[]) => boolean) => {
      const found: [number, number][] = [];
      for (let y = 0; y < png.height; y++)
        for (let x = 0; x < png.width; x++) if (test(png.at(x, y))) found.push([x, y]);
      return found;
    };
    return { png, painted };
  } finally {
    painter.dispose();
    text.dispose();
  }
}

const words = {
  kind: "text" as const,
  x: 10,
  y: 5,
  value: "HHHHHHHH",
  fontFamily: "VT323",
  fontSize: 40,
};

test("text takes a gradient fill over its own box, an outline on top, and a blur", () => {
  // A left-to-right gradient: the first glyphs red, the last blue.
  const gradient = textPixels([
    {
      ...words,
      paint: {
        type: "linear-gradient",
        angle: 0,
        stops: [
          { offset: 0, color: Color.hex("#ff0000") },
          { offset: 1, color: Color.hex("#0000ff") },
        ],
      },
    },
  ]);
  const ink = gradient.painted((rgba) => rgba[3] === 255);
  expect(ink.length).toBeGreaterThan(200);
  const xs = ink.map(([x]) => x);
  const first = gradient.png.at(...ink[xs.indexOf(Math.min(...xs))]);
  const last = gradient.png.at(...ink[xs.indexOf(Math.max(...xs))]);
  expect(first[0]).toBeGreaterThan(200);
  expect(first[2]).toBeLessThan(60);
  expect(last[2]).toBeGreaterThan(200);
  expect(last[0]).toBeLessThan(60);

  // An outline with no fill: glyph edges in the stroke's colour, hollow inside.
  const outlined = textPixels([
    { ...words, paint: { type: "none" }, stroke: { color: Color.hex("#00aa00"), width: 1 } },
  ]);
  const green = outlined.painted((rgba) => rgba[1] > 120 && rgba[0] < 60 && rgba[3] > 200);
  expect(green.length).toBeGreaterThan(100);
  const solid = textPixels([{ ...words, paint: { type: "solid", color: Color.hex("#000000") } }]);
  const filled = solid.painted((rgba) => rgba[3] === 255);
  // The outline traces the glyphs: fewer opaque pixels than the filled text,
  // and every filled glyph's interior is empty in the outline.
  expect(green.length).toBeLessThan(filled.length);
  expect(filled.some(([x, y]) => outlined.png.at(x, y)[3] === 0)).toBe(true);

  // A blur softens the glyphs: partly transparent pixels where the sharp
  // text has none, and ink beyond its sharp edge.
  const blurred = textPixels([
    {
      ...words,
      paint: { type: "solid", color: Color.hex("#000000") },
      effects: [{ type: "blur", amount: 3 }],
    },
  ]);
  const soft = (png: typeof solid) => png.painted((rgba) => rgba[3] > 0 && rgba[3] < 200).length;
  expect(soft(blurred)).toBeGreaterThan(soft(solid) * 3);
  const sharpLeft = Math.min(...filled.map(([x]) => x));
  const blurredLeft = Math.min(...blurred.painted((rgba) => rgba[3] > 0).map(([x]) => x));
  expect(blurredLeft).toBeLessThan(sharpLeft - 2);
});

test("painting never throws: a shape with nothing drawable is skipped", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const failures: unknown[] = [];
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  const surface = requireFixture(
    kit.MakeSurface(40, 40),
    "skia-vector-canvas.test.ts:562: expected kit.MakeSurface(40, 40)",
  );
  try {
    painter.paint(
      surface.getCanvas(),
      {
        width: 40,
        height: 40,
        overlay: [],
        content: [
          {
            kind: "path",
            points: [
              { x: NaN, y: 1 },
              { x: 4, y: Infinity },
            ],
            closed: true,
          },
          { kind: "rectangle", x: 1, y: 1, width: -5, height: 3 },
          { kind: "image", x: 0, y: 0, width: 4, height: 4, source: "data:image/png;base64,AAAA" },
          { ...words, fontSize: 0 },
          // A glyph the face has not got draws as a box; an icon range, which
          // the toolkit refuses, draws nothing.
          { ...words, value: "\u4e2d" },
          {
            kind: "text",
            x: 2,
            y: 2,
            value: "x\uFFFC",
            fontFamily: "nowhere",
            fontSize: 10,
            styled: {
              text: "x\uFFFC",
              links: [],
              ranges: [{ start: 1, end: 2, format: {}, icon: "x" }],
            },
          },
        ],
      },
      0,
      0,
      { left: 0, top: 0, right: 40, bottom: 40 },
      (error) => failures.push(error),
    );
    expect(failures).toEqual([]);
  } finally {
    surface.dispose();
    painter.dispose();
    text.dispose();
  }
});

test("a text the shaper refuses is left out and reported once through the degradation sink", () => {
  /** A text service that refuses one string, as a shaper failure would. */
  class Refusing extends SkiaText {
    override measure(...args: Parameters<SkiaText["measure"]>) {
      if (args[0] === "refused") throw new Error("shaper refused");
      return super.measure(...args);
    }
  }
  const seen: SkiaDegradation[] = [];
  const state: VectorCanvasState = {
    ...handleScene(),
    content: [
      ...handleScene().content,
      {
        kind: "text",
        key: "refused",
        x: 0,
        y: 0,
        value: "refused",
        fontFamily: "VT323",
        fontSize: 12,
      },
    ],
  };
  const app = mounted(state, {
    text: new Refusing(kit, { ui: vt323() }),
    degradations: (value) => seen.push(value),
  });
  try {
    const first = app.frame();
    app.frame();
    // The rest of the scene still draws.
    expect(first.at(20, 20)).toEqual([255, 0, 0, 255]);
    expect(seen).toEqual([
      {
        type: "degraded-renderer-capability",
        renderer: "skia",
        phase: "paint",
        widget: { id: app.canvas.id, kind: "vector-canvas" },
        missing: "vector-text",
      },
    ]);
    // Left out, so it has no box.
    expect(app.canvas.measureNode("refused")).toBeNull();
    expect(formatSkiaDegradation(seen[0])).toStartWith(
      `[skia-admission] widget ${String(app.canvas.id)} (vector-canvas) uses text: Skia could not lay out`,
    );
  } finally {
    app.dispose();
  }
});

test("Skia renders inner/outer/inset bevel, inner shadow and contrast", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const innerBevel = pixels(
      painter.rasterize(
        {
          width: 80,
          height: 80,
          overlay: [],
          content: [
            {
              kind: "rectangle",
              x: 10,
              y: 10,
              width: 60,
              height: 60,
              paint: { type: "solid", color: Color.hex("#4080c0") },
              effects: [{ type: "bevel", mode: "inner", depth: 5, soft: 0, angle: 135 }],
            },
          ],
        },
        1,
        undefined,
        fail,
      ),
    );
    // Top-left inner rim is brightened relative to centre; bottom-right rim is darkened.
    const center = innerBevel.at(40, 40);
    const topLeft = innerBevel.at(12, 12);
    const bottomRight = innerBevel.at(68, 68);
    expect(topLeft[0]).toBeGreaterThan((center[0] ?? 0) + 50);
    expect(bottomRight[2]).toBeLessThan((center[2] ?? 0) - 40);
    expect(innerBevel.at(5, 5)[3]).toBe(0); // inner bevel stays inside the shape

    const insetBevel = pixels(
      painter.rasterize(
        {
          width: 80,
          height: 80,
          overlay: [],
          content: [
            {
              kind: "rectangle",
              x: 10,
              y: 10,
              width: 60,
              height: 60,
              paint: { type: "solid", color: Color.hex("#4080c0") },
              effects: [{ type: "bevel", mode: "inset", depth: 5, soft: 0, angle: 135 }],
            },
          ],
        },
        1,
        undefined,
        fail,
      ),
    );
    // Inset reverses lighting: top-left is darkened, bottom-right brightened.
    const insetCenter = insetBevel.at(40, 40);
    expect(insetBevel.at(12, 12)[2]).toBeLessThan((insetCenter[2] ?? 0) - 40);
    expect(insetBevel.at(68, 68)[0]).toBeGreaterThan((insetCenter[0] ?? 0) + 50);

    const outerBevel = pixels(
      painter.rasterize(
        {
          width: 80,
          height: 80,
          overlay: [],
          content: [
            {
              kind: "rectangle",
              x: 15,
              y: 15,
              width: 50,
              height: 50,
              paint: { type: "solid", color: Color.hex("#4080c0") },
              effects: [{ type: "bevel", mode: "outer", depth: 4, soft: 0, angle: 135 }],
            },
          ],
        },
        1,
        undefined,
        fail,
      ),
    );
    // Outer bevel paints outside the rect: bright top-left, dark bottom-right.
    expect(outerBevel.at(13, 13)[3]).toBeGreaterThan(100);
    expect(outerBevel.at(13, 13)[0]).toBeGreaterThan(200);
    expect(outerBevel.at(66, 66)[3]).toBeGreaterThan(100);
    expect(outerBevel.at(66, 66)[0]).toBeLessThan(50);

    const innerShadow = pixels(
      painter.rasterize(
        {
          width: 80,
          height: 80,
          overlay: [],
          content: [
            {
              kind: "rectangle",
              x: 10,
              y: 10,
              width: 60,
              height: 60,
              paint: { type: "solid", color: Color.hex("#ffffff") },
              effects: [
                { type: "shadow", color: Color.hex("#000000"), blur: 0, dx: 6, dy: 6, inner: true },
              ],
            },
          ],
        },
        1,
        undefined,
        fail,
      ),
    );
    // Top-left interior is darkened; centre remains white; outside stays transparent.
    expect(innerShadow.at(12, 12)[0]).toBeLessThan(30);
    expect(innerShadow.at(40, 40)[0]).toBeGreaterThan(240);
    expect(innerShadow.at(5, 5)[3]).toBe(0);

    const highContrast = pixels(
      painter.rasterize(
        {
          width: 40,
          height: 40,
          overlay: [],
          content: [
            {
              kind: "rectangle",
              x: 0,
              y: 0,
              width: 40,
              height: 40,
              paint: { type: "solid", color: Color.hex("#c04040") },
              effects: [{ type: "adjust", brightness: 1, contrast: 2, saturation: 1 }],
            },
          ],
        },
        1,
        undefined,
        fail,
      ),
    );
    // High contrast pushes bright red toward 255 and dark green/blue toward 0.
    expect(highContrast.at(20, 20)[0]).toBeGreaterThan(240);
    expect(highContrast.at(20, 20)[1]).toBeLessThan(20);
  } finally {
    painter.dispose();
  }
});
