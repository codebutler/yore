import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { accentColor, rgbColor } from "../../gui/internal/widgets/widget.ts";
import {
  buildWindowChrome,
  windowTitlebarHeight,
} from "../../gui/internal/window-frame/application-window.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { FRAME_TITLEBAR } from "./frame-defaults.ts";

const TITLEBAR_STRIPES = FRAME_TITLEBAR.stripes.stops;
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { HARD_STOP_BIAS, backgroundTiles, linearGeometry } from "./linear-gradient.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

// The striped titlebar must come out of Skia exactly as CSS draws it: a
// `repeating-linear-gradient(0deg, …)` sized to the PADDING box (so its phase
// starts just above the 1px bottom rule) and repeated as an image under that
// rule. Skia used to start it at the border box's bottom, one row lower, which
// inverted every stripe against the DOM renderer.

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

const WIDTH = 60;
const OPTIONS = { name: "Saved", dialog: "alert", noMinimize: true, noMaximize: true } as const;
const HEIGHT = windowTitlebarHeight(OPTIONS);

/** Render `child` on a white root and return device row `y`'s colour at the
 * right edge (clear of the caption buttons and the centred title). */
function render(child: Widget, scale: number) {
  const root = new Box()
    .w(WIDTH)
    .h(HEIGHT)
    .background(rgbColor(255, 255, 255))
    .children([child]);
  const width = WIDTH * scale,
    height = HEIGHT * scale;
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-titlebar-stripes.test.ts:50: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: WIDTH,
        viewportHeight: HEIGHT,
        containingWidth: WIDTH,
        containingHeight: HEIGHT,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  renderer.draw(renderer.tree(root.id));
  const image = surface.makeImageSnapshot();
  const pixels = requireFixture(
    image.readPixels(0, 0, {
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    }),
    "skia-titlebar-stripes.test.ts:74: expected image.readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, })",
  );
  image.delete();
  mounted.dispose();
  text.dispose();
  surface.dispose();
  const x = width - 2;
  return (y: number) => Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 3));
}

/** The recipe's period and accent band, read from its typed stops. */
function stripeBands() {
  const stops: readonly {
    readonly position?: { readonly unit: string; readonly value: number };
  }[] = TITLEBAR_STRIPES;
  const px = stops.map((stop) => {
    if (stop.position?.unit !== "px") throw new Error("Titlebar stripes are pixel stops");
    return stop.position.value;
  });
  const accentFrom = requireFixture(px[2], "expected accent start"),
    accentTo = requireFixture(px[3], "expected accent end");
  return { period: requireFixture(px.at(-1), "expected stripe period"), accentFrom, accentTo };
}

/** CSS: is CSS-pixel row `row` (0 = top) an accent stripe, for a box whose
 * gradient positioning area is `paddingHeight` tall with stop 0 at its bottom?
 * Rows below the area (under the bottom rule) repeat the image from its top. */
function cssAccentRow(row: number, paddingHeight: number): boolean {
  const { period, accentFrom, accentTo } = stripeBands();
  const imageRow = ((row % paddingHeight) + paddingHeight) % paddingHeight;
  const fromBottom = paddingHeight - imageRow - 0.5;
  const phase = ((fromBottom % period) + period) % period;
  return phase >= accentFrom && phase < accentTo;
}

function titlebar(): Widget {
  const bar = buildWindowChrome(OPTIONS).titlebar;
  if (!bar) throw new Error("An alert has a titlebar");
  return bar.w(WIDTH);
}

test("the titlebar recipe is a 1px-on, 1px-off stripe over a 20px bar with a 1px rule", () => {
  expect(HEIGHT).toBe(20);
  expect(stripeBands()).toEqual({ period: 2, accentFrom: 1, accentTo: 2 });
});

for (const scale of [1, 2])
  test(`Skia draws the titlebar's stripes in CSS's phase at scale ${String(scale)}`, () => {
    const striped = render(titlebar(), scale);
    // The same bar with no stripes: what a clear row (and the rule) looks like.
    const plain = render(titlebar().paint({ repeatingLinearGradient: undefined }), scale);
    const paddingHeight = HEIGHT - 1;
    for (let device = 0; device < HEIGHT * scale; device++) {
      const row = Math.floor(device / scale);
      const accent = row < paddingHeight && cssAccentRow(row, paddingHeight);
      if (accent) expect(striped(device)).not.toEqual(plain(device));
      else expect(striped(device)).toEqual(plain(device));
    }
    // The row just above the rule is clear; the one above it is a stripe.
    expect(striped((paddingHeight - 1) * scale)).toEqual(plain((paddingHeight - 1) * scale));
    expect(striped((paddingHeight - 2) * scale)).not.toEqual(plain((paddingHeight - 2) * scale));
    // Under the translucent rule CSS repeats the image's top row (clear).
    expect(cssAccentRow(paddingHeight, paddingHeight)).toBe(false);
  });

test("without a bottom rule the stripes start at the box's own bottom", () => {
  // Same paint, no border: the phase moves down a row, so the top row flips.
  const bare = () => {
    const box = new Box().w(WIDTH).h(HEIGHT).boxBorder();
    widgetKernel(box).paint({ repeatingLinearGradient: FRAME_TITLEBAR.stripes });
    return box;
  };
  const ruled = () => bare().borderBottom(accentColor(0.55));
  const bareRows = render(bare(), 1),
    bareRef = render(new Box().w(WIDTH).h(HEIGHT), 1);
  const ruledRows = render(ruled(), 1),
    ruledRef = render(new Box().w(WIDTH).h(HEIGHT).boxBorder().borderBottom(accentColor(0.55)), 1);
  for (let row = 0; row < HEIGHT; row++) {
    const expected: unknown = cssAccentRow(row, HEIGHT)
      ? expect.not.objectContaining(bareRef(row))
      : bareRef(row);
    expect(bareRows(row)).toEqual(expected);
  }
  expect(bareRows(0)).not.toEqual(bareRef(0));
  expect(ruledRows(0)).toEqual(ruledRef(0));
});

test("the gradient line starts at the positioning area's edge", () => {
  const area = { left: 0, top: 0, right: 60, bottom: 19, width: 60, height: 19 };
  const line = linearGeometry(
    {
      angleDegrees: 0,
      stops: TITLEBAR_STRIPES.map((stop) => ({
        color: { token: "accent" },
        position: stop.position,
      })),
    } as never,
    area,
  );
  // The stripes have hard stops, so the line sits HARD_STOP_BIAS along itself.
  expect(line.start).toEqual([30, 19 - HARD_STOP_BIAS]);
  expect(line.end).toEqual([30, 17 - HARD_STOP_BIAS]);
  expect(line.offsets).toEqual([0, 0.5, 0.5, 1]);
});

test("hard-stop edges never tie with a device pixel centre at common scales", () => {
  // A 2 px repeating pattern with its edge at 1 px (the boot curtain's
  // scanlines): at scale 1.5 every odd CSS px is a device pixel centre.
  const area = { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };
  const px = (value: number) => ({ unit: "px" as const, value });
  const line = linearGeometry(
    {
      angleDegrees: 0,
      stops: [px(0), px(1), px(1), px(2)].map((position) => ({
        color: { token: "accent" },
        position,
      })),
    } as never,
    area,
  );
  const period = line.start[1] - line.end[1];
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 3])
    for (let k = 0; k < 900; k++) {
      // Edges at the stops' offsets, repeated every period, upward from start.
      for (const offset of [0, 0.5]) {
        const device = (line.start[1] - (k + offset) * period) * scale;
        expect(Math.abs(device - Math.floor(device) - 0.5)).toBeGreaterThan(1e-3);
      }
    }
  // A soft gradient keeps its exact line.
  const soft = linearGeometry(
    {
      angleDegrees: 0,
      stops: [px(0), px(2)].map((position) => ({ color: { token: "accent" }, position })),
    } as never,
    area,
  );
  expect(soft.start).toEqual([720, 900]);
});

test("a background repeats from its positioning area across the border box", () => {
  const padding = { left: 1, top: 1, right: 11, bottom: 6, width: 10, height: 5 };
  const border = { left: 0, top: 0, right: 12, bottom: 7, width: 12, height: 7 };
  const tiles = backgroundTiles(padding, border);
  expect(tiles.map(({ dx, dy }) => [dx, dy])).toEqual([
    [-10, -5],
    [0, -5],
    [10, -5],
    [-10, 0],
    [0, 0],
    [10, 0],
    [-10, 5],
    [0, 5],
    [10, 5],
  ]);
  expect(tiles[4].clip).toEqual(padding);
  expect(tiles[7].clip).toEqual({ left: 1, top: 6, right: 11, bottom: 7, width: 10, height: 1 });
  expect(backgroundTiles({ ...padding, height: 0, bottom: 1 }, border)).toEqual([]);
});
