import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type { CanvasPrimitive, CanvasSceneState, ThemeColor } from "./types.ts";
import { SkiaCanvasScenes } from "./skia-canvas-scene.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { resolveThemeColor } from "./skia-painter.ts";
import { CORE_FONT_FACES, CORE_FONT_ASSETS, type LoadedCoreFonts } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const red = { rgb: [255, 0, 0], opacity: 1 } as const;
const blue = { rgb: [0, 0, 255], opacity: 1 } as const;
const green = { rgb: [0, 255, 0], opacity: 1 } as const;
const palette = themePalette("light");
const scene = (
  primitives: readonly CanvasPrimitive[],
  resolution: "fixed" | "device" = "fixed",
): CanvasSceneState => ({ width: 32, height: 32, resolution, primitives });

function fixture(
  api: SkiaApi = kit,
  read: (source: string, signal: AbortSignal) => Promise<Uint8Array> = async () => {
    throw new Error("No test asset");
  },
  fonts?: LoadedCoreFonts,
) {
  const surface = api.MakeSurface(64, 64)!;
  const canvas = surface.getCanvas();
  const text = new SkiaText(api, fonts ?? { ui: face, mono: face, display: face });
  let allocations = 0,
    releases = 0,
    invalidations = 0,
    failPaint = false;
  const frame = new Proxy(canvas, {
    get(target, key) {
      if (key === "makeSurface")
        return (info: Parameters<SkiaCanvas["makeSurface"]>[0]) => {
          allocations++;
          const backing = target.makeSurface(info);
          if (!backing) return null;
          const getCanvas = backing.getCanvas.bind(backing);
          backing.getCanvas = () =>
            new Proxy(getCanvas(), {
              get(context, method) {
                if (method === "drawRect" && failPaint)
                  return () => {
                    throw new Error("scene paint failed");
                  };
                const value = Reflect.get(context, method);
                return typeof value === "function" ? value.bind(context) : value;
              },
            });
          const release = backing.dispose.bind(backing);
          backing.dispose = () => {
            releases++;
            release();
          };
          return backing;
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const owner = new SkiaCanvasScenes(api, text, read, () => {
    invalidations++;
  });
  let currentPalette = palette;
  const resolve = (value: ThemeColor) => {
    const color = resolveThemeColor(value, currentPalette, currentPalette.foreground);
    return api.Color(...color.rgb, color.opacity);
  };
  return {
    owner,
    text,
    setPalette(value: typeof palette) {
      currentPalette = value;
    },
    failPaint(value: boolean) {
      failPaint = value;
    },
    allocations: () => allocations,
    releases: () => releases,
    invalidations: () => invalidations,
    image(value: CanvasSceneState, scale = 1) {
      owner.reconcile(new Map([[1, value]]));
      return owner.image(
        1,
        value,
        frame,
        scale,
        currentPalette,
        currentPalette.foreground,
        "light",
        resolve,
      );
    },
    pixels(value: CanvasSceneState, scale = 1) {
      const image = this.image(value, scale);
      canvas.clear(api.TRANSPARENT);
      canvas.drawImage(image, 0, 0);
      const pixels = canvas.readPixels(0, 0, {
        width: 64,
        height: 64,
        colorType: api.ColorType.RGBA_8888,
        alphaType: api.AlphaType.Unpremul,
        colorSpace: api.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Expected RGBA bytes");
      return pixels;
    },
    dispose() {
      owner.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}
const pixel = (data: Uint8Array, x: number, y: number) =>
  Array.from(data.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 4));

const cases: Record<string, readonly CanvasPrimitive[]> = {
  rectangle: [
    { type: "rectangle", origin: [2, 2], size: [12, 10], fill: red, stroke: blue, strokeWidth: 2 },
  ],
  line: [{ type: "line", from: [2, 4], to: [25, 4], color: red, width: 3, cap: "round" }],
  circle: [
    { type: "circle", center: [16, 16], radius: 10, fill: red, stroke: blue, strokeWidth: 2 },
  ],
  ellipse: [
    { type: "ellipse", center: [16, 16], radius: [10, 5], rotation: Math.PI / 4, fill: green },
  ],
  sector: [
    {
      type: "sector",
      center: [16, 16],
      innerRadius: 5,
      outerRadius: 12,
      startAngle: 0,
      endAngle: Math.PI * 1.5,
      fill: red,
    },
  ],
  path: [
    {
      type: "path",
      commands: [
        { type: "move", to: [2, 20] },
        { type: "quadratic", control: [5, 0], to: [12, 12] },
        { type: "cubic", control1: [16, 24], control2: [20, 0], to: [28, 20] },
        { type: "close" },
      ],
      fill: green,
      stroke: blue,
    },
  ],
  arc: [
    {
      type: "path",
      commands: [
        { type: "arc", center: [16, 16], radius: 10, startAngle: 0, endAngle: Math.PI * 2 },
      ],
      stroke: red,
      strokeWidth: 2,
    },
  ],
  text: [
    {
      type: "text",
      text: "AB",
      at: [16, 16],
      size: 10,
      color: red,
      align: "center",
      baseline: "middle",
    },
  ],
  linear: [
    {
      type: "rectangle",
      origin: [0, 0],
      size: [32, 32],
      fill: {
        type: "linear-gradient",
        from: [0, 0],
        to: [32, 0],
        stops: [
          { offset: 0, color: red },
          { offset: 1, color: blue },
        ],
      },
    },
  ],
  radial: [
    {
      type: "circle",
      center: [16, 16],
      radius: 16,
      fill: {
        type: "radial-gradient",
        center: [16, 16],
        radius: [16, 8],
        stops: [
          { offset: 0, color: red },
          { offset: 1, color: blue },
        ],
      },
    },
  ],
  conic: [
    {
      type: "rectangle",
      origin: [0, 0],
      size: [32, 32],
      fill: {
        type: "conic-gradient",
        center: [16, 16],
        angle: Math.PI / 2,
        stops: [
          { offset: 0, color: red },
          { offset: 1, color: blue },
        ],
      },
    },
  ],
  dither: [
    {
      type: "rectangle",
      origin: [0, 0],
      size: [32, 32],
      fill: red,
      dither: { density: 0.5, surface: blue },
    },
  ],
  shadow: [
    {
      type: "rectangle",
      origin: [4, 4],
      size: [10, 10],
      fill: red,
      shadow: { color: blue, blur: 2, offset: [4, 4] },
    },
  ],
};

for (const [name, primitives] of Object.entries(cases))
  test(`scene paints existing ${name} values`, () => {
    const f = fixture();
    try {
      const data = f.pixels(scene(primitives));
      expect(data.some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
      expect(pixel(data, 50, 50)).toEqual([0, 0, 0, 0]);
    } finally {
      f.dispose();
    }
  });

test("scene group clip, transform and per-primitive opacity preserve compositing", () => {
  const f = fixture();
  try {
    const data = f.pixels(
      scene([
        {
          type: "group",
          transform: { translate: [8, 4], scale: [2, 2] },
          clip: { type: "rectangle", origin: [0, 0], size: [4, 4] },
          opacity: 0.5,
          children: [
            { type: "rectangle", origin: [0, 0], size: [12, 12], fill: red },
            { type: "rectangle", origin: [0, 0], size: [2, 2], fill: blue },
          ],
        },
      ]),
    );
    expect(pixel(data, 14, 10)).toEqual([255, 0, 0, 128]);
    expect(pixel(data, 18, 10)).toEqual([0, 0, 0, 0]);
    expect(pixel(data, 9, 5)[3]).toBe(192);
  } finally {
    f.dispose();
  }
});

test("pixel values ignore scene transforms, clip, opacity and device scaling", () => {
  const f = fixture();
  try {
    const data = f.pixels(
      scene(
        [
          {
            type: "group",
            transform: { translate: [20, 20], scale: [3, 3] },
            opacity: 0,
            clip: { type: "rectangle", origin: [0, 0], size: [1, 1] },
            children: [
              {
                type: "pixels",
                origin: [2, 3],
                pixels: { width: 1, height: 1, data: Uint8ClampedArray.of(123, 45, 67, 255) },
              },
            ],
          },
        ],
        "device",
      ),
      2,
    );
    expect(pixel(data, 2, 3)).toEqual([123, 45, 67, 255]);
    expect(pixel(data, 4, 6)).toEqual([0, 0, 0, 0]);
  } finally {
    f.dispose();
  }
});

test("scene backing reuses unchanged content and retires exact resized and removed resources", () => {
  const f = fixture();
  const value = scene(cases.rectangle, "device");
  try {
    const first = f.image(value);
    expect(f.image(value)).toBe(first);
    expect(f.allocations()).toBe(1);
    const next = f.image(value, 2);
    expect(next.width()).toBe(64);
    expect(f.allocations()).toBe(2);
    expect(f.releases()).toBe(1);
    expect(f.image(scene(cases.circle, "device"), 2)).not.toBe(next);
    expect(f.allocations()).toBe(2);
    f.owner.reconcile(new Map());
    expect(f.releases()).toBe(2);
  } finally {
    f.dispose();
  }
});

test("encoded images draw through the actual decoder with source cropping", async () => {
  const f = fixture();
  const image = kit.MakeImage(
    {
      width: 2,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    },
    Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255),
    8,
  )!;
  const encoded = image.encodeToBytes(kit.ImageFormat.PNG)!;
  image.delete();
  try {
    const value = scene([
      {
        type: "image",
        image: { type: "image", src: "unused", width: 2, height: 1, encoded },
        origin: [4, 4],
        source: [1, 0, 1, 1],
        size: [8, 8],
        pixelated: true,
      },
    ]);
    expect(pixel(f.pixels(value), 7, 7)).toEqual([0, 0, 255, 255]);
    await Promise.resolve();
    expect(pixel(f.pixels(value), 7, 7)).toEqual([0, 0, 255, 255]);
  } finally {
    f.dispose();
  }
});

test("removed scene cancels pending image ownership and ignores stale completion", async () => {
  let complete!: (value: Uint8Array) => void;
  let signal: AbortSignal | undefined;
  const f = fixture(kit, (_source, abort) => {
    signal = abort;
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  try {
    f.image(
      scene([
        {
          type: "image",
          image: { type: "image", src: "pending", width: 1, height: 1 },
          origin: [0, 0],
        },
      ]),
    );
    expect(signal?.aborted).toBe(false);
    f.owner.reconcile(new Map());
    expect(signal?.aborted).toBe(true);
    complete(new Uint8Array([0]));
    await Promise.resolve();
    await Promise.resolve();
    expect(f.invalidations()).toBe(0);
  } finally {
    f.dispose();
  }
});

const library = process.env.YORE_SKIA_FFI_LIBRARY;
(library ? test : test.skip)(
  "actual FFI and CanvasKit scene primitives use matching raster operations",
  async () => {
    const { createNativeSkia } = await import("../native/skia/ffi.ts");
    const native = createNativeSkia(library!);
    const f = fixture(native.kit),
      reference = fixture();
    try {
      const report: Array<{ name: string; maximum: number; alpha: number }> = [];
      for (const [name, primitives] of Object.entries(cases)) {
        const a = f.pixels(scene(primitives)),
          b = reference.pixels(scene(primitives));
        let maximum = 0;
        for (let i = 0; i < a.length; i++) maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
        let alpha = 0;
        for (let i = 3; i < a.length; i += 4) alpha = Math.max(alpha, Math.abs(a[i] - b[i]));
        report.push({ name, maximum, alpha });
      }
      for (const { name, maximum, alpha } of report) {
        expect(alpha).toBe(0);
        // Pinned Skia lowp NEON xy_to_radius differs by at most two RGB values.
        // The same binding with scalar or highp radius is byte-exact to WASM.
        // Keep this allowance local to radial color; all other operations stay exact.
        expect(maximum).toBeLessThanOrEqual(name === "radial" ? 2 : 0);
      }
    } finally {
      f.dispose();
      reference.dispose();
      native.dispose();
    }
  },
);

test("failed scene resize painting releases the candidate and preserves the previous snapshot", () => {
  const f = fixture();
  const value = scene(cases.rectangle, "device");
  try {
    const old = f.image(value);
    f.failPaint(true);
    expect(() => f.image(value, 2)).toThrow("scene paint failed");
    expect(f.allocations()).toBe(2);
    expect(f.releases()).toBe(1);
    expect(f.image(value)).toBe(old);
    f.failPaint(false);
    expect(f.image(value, 2).width()).toBe(64);
    expect(f.releases()).toBe(2);
  } finally {
    f.dispose();
  }
  expect(f.releases()).toBe(3);
});

test("scene theme changes repaint the cached backing without reallocating it", () => {
  const f = fixture();
  try {
    const value = scene([
      { type: "rectangle", origin: [0, 0], size: [32, 32], fill: { token: "accent", opacity: 1 } },
    ]);
    const image = f.image(value);
    expect(f.image(value)).toBe(image);
    f.setPalette({ ...palette, accent: blue });
    const next = f.image(value);
    expect(next).not.toBe(image);
    expect(f.allocations()).toBe(1);
    expect(pixel(f.pixels(value), 10, 10)).toEqual([0, 0, 255, 255]);
  } finally {
    f.dispose();
  }
});

test.skipIf(!process.env.YORE_SKIA_FFI_LIBRARY)(
  "scene core fonts and preserved whitespace match actual FFI raster and advances",
  async () => {
    const { createNativeSkia } = await import("../native/skia/ffi.ts");
    const native = createNativeSkia(process.env.YORE_SKIA_FFI_LIBRARY!);
    const fonts: LoadedCoreFonts = {
      faces: Object.fromEntries(
        Object.values(CORE_FONT_FACES).map((face) => [
          face.id,
          new Uint8Array(readFileSync(new URL(`../../../${face.path}`, import.meta.url))).buffer,
        ]),
      ),
      stacks: Object.fromEntries(
        Object.entries(CORE_FONT_ASSETS).map(([role, faces]) => [
          role,
          faces.map((face) => face.id),
        ]),
      ),
    };
    const actual = fixture(native.kit, undefined, fonts);
    const reference = fixture(kit, undefined, fonts);
    try {
      const report = [];
      for (const family of ["ui", "mono", "display"] as const) {
        for (const weight of [400, 700]) {
          const style = { family, weight, size: 10, nowrap: true, letterSpacing: 0.03 } as const;
          const value = " A  B ";
          expect(actual.text.measureCanvas(value, style)).toEqual(
            reference.text.measureCanvas(value, style),
          );
          const content = scene([
            {
              type: "text",
              text: value,
              family,
              weight,
              size: 10,
              at: [0, 20],
              color: red,
            },
          ]);
          const a = actual.pixels(content),
            b = reference.pixels(content);
          let maximum = 0,
            alpha = 0;
          for (let i = 0; i < a.length; i++) {
            maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
            if (i % 4 === 3) alpha = Math.max(alpha, Math.abs(a[i] - b[i]));
          }
          report.push({ family, weight, maximum, alpha });
        }
      }
      for (const { family, maximum, alpha } of report) {
        expect(alpha).toBe(0);
        // Bitcount's color glyphs differ by one RGB value in native NEON.
        // The identical binding with Skia's scalar pipeline is byte-exact.
        expect(maximum).toBeLessThanOrEqual(family === "display" ? 1 : 0);
      }
    } finally {
      actual.dispose();
      reference.dispose();
      native.dispose();
    }
  },
);
