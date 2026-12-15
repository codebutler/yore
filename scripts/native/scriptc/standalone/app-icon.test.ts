// A packaged app's icon is its manifest glyph. Most glyphs are SVG documents,
// which CanvasKit draws none of: the bundle's own Skia library draws them.
// Needs YORE_SKIA_FFI_LIBRARY (a built libyore-skia).
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import type { SkiaApi } from "../../../../sdk/platform/renderer/skia-api.ts";
import { iconAsset } from "../../../../sdk/platform/icon-assets.ts";
import { required } from "../../../../sdk/std/testing/required.ts";
import { renderAppIcon } from "./app-icon.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest(
  "an app whose glyph is an SVG document gets an icon showing it",
  async () => {
    // Solitaire's spade is one (a Noun Project SVG, not a packed glyph).
    expect(iconAsset("px-spade")).toEndWith(".svg");
    const folder = await mkdtemp(join(tmpdir(), "yore-app-icon-"));
    try {
      const icns = join(folder, "AppIcon.icns");
      await renderAppIcon("px-spade", icns, required(library, "app-icon: library"));
      execFileSync("/usr/bin/iconutil", ["-c", "iconset", icns, "-o", join(folder, "out.iconset")]);
      const names = await readdir(join(folder, "out.iconset"));
      expect(names).toContain("icon_512x512@2x.png");
      // The glyph is drawn: the middle of the spade is not the tile's colour.
      const kit = (await init({
        locateFile: (name: string) =>
          fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
      })) as unknown as SkiaApi;
      const png = await readFile(join(folder, "out.iconset", "icon_512x512.png"));
      const image = required(kit.MakeImageFromEncoded(png), "app-icon: decoded");
      const pixel = (x: number, y: number) => [
        ...required(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "app-icon: pixel",
        ),
      ];
      const tile = pixel(100, 256);
      expect(tile[3]).toBe(255);
      expect(pixel(256, 256)).not.toEqual(tile);
      image.delete();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
  60_000,
);
