// A packaged app's icon: its manifest glyph (`px-*`) on a Yore app-icon tile,
// drawn by the Skia renderer's own icon painter (the glyph is the one the
// app's windows show), at every size a macOS .icns holds, then packed by
// `iconutil`.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { iconAsset } from "../../../../sdk/platform/icon-assets.ts";
import { themePalette } from "../../../../sdk/platform/theme-palette.ts";
import type { SkiaApi } from "../../../../sdk/platform/renderer/skia-api.ts";
import { SkiaIcons } from "../../../../sdk/platform/renderer/skia-icons.ts";
import type { CanvasPixels } from "../../../../sdk/platform/renderer/canvas-values-contract.ts";
import { svgImageSize } from "../../../../sdk/platform/renderer/svg-image-size.ts";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import { repository } from "./build.ts";

/** The pixel sizes rendered, and the iconset names each fills. */
const SIZES: ReadonlyArray<readonly [number, readonly string[]]> = [
  [16, ["icon_16x16.png"]],
  [32, ["icon_16x16@2x.png", "icon_32x32.png"]],
  [64, ["icon_32x32@2x.png"]],
  [128, ["icon_128x128.png"]],
  [256, ["icon_128x128@2x.png", "icon_256x256.png"]],
  [512, ["icon_256x256@2x.png", "icon_512x512.png"]],
  [1024, ["icon_512x512@2x.png"]],
];

/** The glyph's box at `size`: half the tile, a whole multiple of its
 *  24-unit pixel grid once that is at least one device pixel per unit, so
 *  the pixel art stays crisp. */
function glyphBox(size: number): number {
  const half = size * 0.5;
  return half >= 24 ? Math.floor(half / 24) * 24 : Math.round(half);
}

/** The largest glyph any icon size draws. */
const LARGEST_GLYPH = glyphBox(Math.max(...SIZES.map(([size]) => size)));

/** A glyph that is an SVG document (most of the icon sets are; the packed
 *  `.picon` ones are not), drawn to pixels by the bundle's own Skia library:
 *  CanvasKit here draws no SVG. It is drawn at the largest glyph's size, so
 *  every icon size scales it down. */
function svgRasterizer(library: string) {
  const { kit } = createNativeSkia(library);
  if (!kit.MakeSVG) throw new Error("This Skia library does not draw SVG documents");
  const makeSvg = kit.MakeSVG.bind(kit);
  const fonts = kit.TypefaceFontProvider.Make();
  return (bytes: Uint8Array): Promise<CanvasPixels> => {
    const document = makeSvg(fonts, bytes);
    if (!document) return Promise.reject(new Error("Invalid SVG app icon"));
    try {
      const own = svgImageSize(bytes, document.width, document.height);
      const scale = LARGEST_GLYPH / Math.max(own.width, own.height);
      const width = Math.max(1, Math.round(own.width * scale));
      const height = Math.max(1, Math.round(own.height * scale));
      const surface = kit.MakeSurface(width, height);
      if (!surface) throw new Error("Could not create an SVG app icon surface");
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        document.render(canvas, 0, 0, width, height);
        const data = canvas.readPixels(0, 0, {
          width,
          height,
          alphaType: kit.AlphaType.Unpremul,
          colorType: kit.ColorType.RGBA_8888,
          colorSpace: kit.ColorSpace.SRGB,
        });
        if (!data) throw new Error("Could not read an SVG app icon's pixels");
        return Promise.resolve({ width, height, data: new Uint8ClampedArray(data.buffer) });
      } finally {
        surface.dispose();
      }
    } finally {
      document.delete();
    }
  };
}

/** Renders `icon` (a manifest `px-*` name) to `out` (an `.icns` file);
 *  `library` is the bundle's Skia library, which draws an SVG glyph. */
export async function renderAppIcon(icon: string, out: string, library: string): Promise<void> {
  const asset = iconAsset(icon);
  if (!asset) throw new Error("Unknown app icon: " + icon);
  const kit = (await init({
    locateFile: (name: string) =>
      fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
  })) as unknown as SkiaApi;
  const read = async (source: string) => new Uint8Array(await readFile(join(repository, source)));
  const palette = themePalette("light");
  const icons = new SkiaIcons(kit, read, undefined, {
    rasterizeSvg: asset.endsWith(".svg") ? svgRasterizer(library) : undefined,
  });
  const iconset = await mkdtemp(join(tmpdir(), "yore-iconset-"));
  try {
    await icons.load(asset);
    const folder = join(iconset, "AppIcon.iconset");
    execFileSync("/bin/mkdir", ["-p", folder]);
    for (const [size, names] of SIZES) {
      const surface = kit.MakeSurface(size, size);
      if (!surface) throw new Error("Could not allocate an icon surface");
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        // macOS's icon grid: an 824-unit body centred on 1024, its corners
        // rounded at 185.
        const unit = size / 1024;
        const inset = 100 * unit;
        const body = kit.LTRBRect(inset, inset, size - inset, size - inset);
        const rounded = kit.RRectXY(body, 185 * unit, 185 * unit);
        const paint = new kit.Paint();
        try {
          paint.setAntiAlias(true);
          paint.setStyle(kit.PaintStyle.Fill);
          paint.setColor(kit.Color(...palette.window.rgb, 1));
          canvas.drawRRect(rounded, paint);
          paint.setStyle(kit.PaintStyle.Stroke);
          paint.setStrokeWidth(Math.max(1, 12 * unit));
          paint.setColor(kit.Color(...palette.foreground.rgb, 0.35));
          canvas.drawRRect(rounded, paint);
        } finally {
          paint.delete();
        }
        const box = glyphBox(size);
        const left = Math.round((size - box) / 2);
        icons.drawAsset(
          canvas,
          asset,
          { left, top: left, width: box, height: box, right: left + box, bottom: left + box },
          palette.accent,
        );
        surface.flush();
        const image = surface.makeImageSnapshot();
        try {
          const png = image.encodeToBytes();
          if (!png) throw new Error("Could not encode the icon");
          for (const name of names) await writeFile(join(folder, name), png);
        } finally {
          image.delete();
        }
      } finally {
        surface.dispose();
      }
    }
    execFileSync("/usr/bin/iconutil", ["-c", "icns", folder, "-o", resolve(out)]);
  } finally {
    icons.dispose();
    await rm(iconset, { recursive: true, force: true });
  }
}
