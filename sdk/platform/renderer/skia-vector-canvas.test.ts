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
  const image = kit.MakeImageFromEncoded(png)!;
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

const dataUrlBytes = (url: string) => Uint8Array.from(Buffer.from(url.split(",")[1], "base64"));
const near = (actual: number[], expected: number[], tolerance = 3) =>
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);

test("Skia's PNG of the fixture scene matches the DOM renderer's", () => {
  const text = new SkiaText(kit, { ui: vt323() });
  const painter = new SkiaVectorCanvasPainter(kit, text, color);
  try {
    const skia = pixels(dataUrlBytes(painter.rasterize(scene(), 1)));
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
      dataUrlBytes(painter.rasterize(scene(), 2, { x: 130, y: 12, width: 60, height: 40 })),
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
    expect(measured).toEqual({ x: 44, y: 161, width: expect.closeTo(79.2, 1), height: 18 });
  } finally {
    painter.dispose();
    text.dispose();
  }
});

function mounted(state: VectorCanvasState) {
  const canvas = new VectorCanvas(state);
  const root = new Box().flow("column").w(120).h(80).child(canvas);
  const surface = kit.MakeSurface(120, 80)!;
  const text = new SkiaText(kit, { ui: vt323() });
  const renderer = new SkiaWidgetRenderer();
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
        const bytes = image.encodeToBytes(kit.ImageFormat.PNG)!;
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

test("exportPng rasterizes through Skia; the text field edits through the shared session", async () => {
  const state = handleScene();
  const app = mounted(state);
  const edits: VectorCanvasTextEdit[] = [];
  app.canvas.onTextEdit((edit) => edits.push(edit));
  try {
    app.frame();
    const png = pixels(dataUrlBytes(await app.canvas.exportPng()));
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
