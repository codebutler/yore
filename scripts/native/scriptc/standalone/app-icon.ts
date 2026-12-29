// A packaged app's icon: its manifest glyph (`px-*`) on a Yore app-icon tile,
// drawn by the Skia renderer's own icon painter (the glyph is the one the
// app's windows show). macOS gets every size a .icns holds, packed by
// `iconutil`: a rounded tile inset on transparency, macOS's icon grid. iOS
// gets one opaque, full-bleed 1024 square (iOS rounds the corners itself and
// shows transparency as black), compiled by `actool` into the bundle's
// Assets.car with the loose PNGs and Info.plist keys it derives from it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

/** How the tile under the glyph is drawn: macOS's rounded body inset on
 *  transparency, or iOS's opaque square to the edges. */
export type IconTile = "macos" | "ios";

/** Draws `icon` (a manifest `px-*` name) on a `tile` at each of `sizes`,
 *  calling `write` with each size's PNG; `library` is a native Skia library
 *  of the build host's, which draws an SVG glyph. */
async function drawAppIcon(
  icon: string,
  library: string,
  tile: IconTile,
  sizes: readonly number[],
  write: (size: number, png: Uint8Array) => Promise<void>,
): Promise<void> {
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
  try {
    await icons.load(asset);
    for (const size of sizes) {
      const surface = kit.MakeSurface(size, size);
      if (!surface) throw new Error("Could not allocate an icon surface");
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        const paint = new kit.Paint();
        try {
          paint.setAntiAlias(true);
          paint.setStyle(kit.PaintStyle.Fill);
          paint.setColor(kit.Color(...palette.window.rgb, 1));
          if (tile === "ios") {
            canvas.drawRect(kit.LTRBRect(0, 0, size, size), paint);
          } else {
            // macOS's icon grid: an 824-unit body centred on 1024, its
            // corners rounded at 185.
            const unit = size / 1024;
            const inset = 100 * unit;
            const body = kit.LTRBRect(inset, inset, size - inset, size - inset);
            const rounded = kit.RRectXY(body, 185 * unit, 185 * unit);
            canvas.drawRRect(rounded, paint);
            paint.setStyle(kit.PaintStyle.Stroke);
            paint.setStrokeWidth(Math.max(1, 12 * unit));
            paint.setColor(kit.Color(...palette.foreground.rgb, 0.35));
            canvas.drawRRect(rounded, paint);
          }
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
          await write(size, png);
        } finally {
          image.delete();
        }
      } finally {
        surface.dispose();
      }
    }
  } finally {
    icons.dispose();
  }
}

/** Renders `icon` (a manifest `px-*` name) to `out` (an `.icns` file);
 *  `library` is the bundle's Skia library, which draws an SVG glyph. */
export async function renderAppIcon(icon: string, out: string, library: string): Promise<void> {
  const iconset = await mkdtemp(join(tmpdir(), "yore-iconset-"));
  try {
    const folder = join(iconset, "AppIcon.iconset");
    await mkdir(folder, { recursive: true });
    const names = new Map(SIZES);
    await drawAppIcon(icon, library, "macos", [...names.keys()], async (size, png) => {
      for (const name of names.get(size) ?? []) await writeFile(join(folder, name), png);
    });
    execFileSync("/usr/bin/iconutil", ["-c", "icns", folder, "-o", resolve(out)]);
  } finally {
    await rm(iconset, { recursive: true, force: true });
  }
}

/** The sizes a Linux icon theme holds an app's icon in. */
export const HICOLOR_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;

/** Writes `icon` as `name` into the freedesktop icon theme folder `hicolor`
 *  (`<size>x<size>/apps/<name>.png`), on the macOS tile. */
export async function writeHicolorIcon(
  icon: string,
  name: string,
  hicolor: string,
  library: string,
): Promise<void> {
  await drawAppIcon(icon, library, "macos", HICOLOR_SIZES, async (size, png) => {
    const folder = join(hicolor, `${String(size)}x${String(size)}`, "apps");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${name}.png`), png);
  });
}

/** The one size an iOS app icon is drawn at; `actool` makes the rest. */
export const IOS_ICON_SIZE = 1024;

/** Writes `icon`'s iOS app icon set to `catalog` (a new `.xcassets`
 *  folder): `AppIcon.appiconset` holding one opaque, full-bleed
 *  {@link IOS_ICON_SIZE} PNG for every iPhone and iPad size. */
export async function writeIosIconCatalog(
  icon: string,
  catalog: string,
  library: string,
): Promise<void> {
  const set = join(catalog, "AppIcon.appiconset");
  await mkdir(set, { recursive: true });
  const info = { author: "xcode", version: 1 };
  await writeFile(join(catalog, "Contents.json"), JSON.stringify({ info }));
  const filename = `AppIcon-${String(IOS_ICON_SIZE)}.png`;
  await writeFile(
    join(set, "Contents.json"),
    JSON.stringify({
      images: [
        {
          filename,
          idiom: "universal",
          platform: "ios",
          size: `${String(IOS_ICON_SIZE)}x${String(IOS_ICON_SIZE)}`,
        },
      ],
      info,
    }),
  );
  await drawAppIcon(icon, library, "ios", [IOS_ICON_SIZE], (_, png) =>
    writeFile(join(set, filename), png),
  );
}

/** Compiles `icon`'s iOS app icon into `app` (an iOS bundle being made):
 *  `actool` writes its Assets.car and the loose PNGs older SpringBoards
 *  read, and its partial Info.plist (CFBundleIcons, CFBundleIcons~ipad) is
 *  merged into the bundle's. `target` picks the platform actool compiles
 *  for. Runs before the bundle is signed. */
export async function compileIosAppIcon(
  icon: string,
  app: string,
  library: string,
  options: { readonly target: "simulator" | "device"; readonly minimumOs: string },
): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), "yore-ios-icon-"));
  try {
    const catalog = join(work, "Assets.xcassets");
    await writeIosIconCatalog(icon, catalog, library);
    const partial = join(work, "partial.plist");
    const output = execFileSync(
      "xcrun",
      [
        "actool",
        "--compile",
        resolve(app),
        "--platform",
        options.target === "simulator" ? "iphonesimulator" : "iphoneos",
        "--minimum-deployment-target",
        options.minimumOs,
        "--app-icon",
        "AppIcon",
        "--output-partial-info-plist",
        partial,
        "--target-device",
        "iphone",
        "--target-device",
        "ipad",
        "--errors",
        "--warnings",
        "--output-format",
        "human-readable-text",
        catalog,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    // actool reports problems on stdout and still exits 0.
    if (/: (error|warning):/.test(output)) throw new Error("actool: " + output.trim());
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Merge ${partial}`, join(app, "Info.plist")]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
