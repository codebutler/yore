// A packaged app's icon is its manifest glyph. Most glyphs are SVG documents,
// which CanvasKit draws none of: the bundle's own Skia library draws them.
// Needs YORE_SKIA_FFI_LIBRARY (a built libyore-skia).
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import type { SkiaApi } from "../../../../sdk/platform/renderer/skia-api.ts";
import { iconAsset } from "../../../../sdk/platform/icon-assets.ts";
import { required } from "../../../../sdk/std/testing/required.ts";
import {
  compileIosAppIcon,
  IOS_ICON_SIZE,
  renderAppIcon,
  writeIosIconCatalog,
} from "./app-icon.ts";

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

const decode = async () =>
  (await init({
    locateFile: (name: string) =>
      fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
  })) as unknown as SkiaApi;

nativeTest(
  "an iOS app icon is one opaque, full-bleed square showing the glyph",
  async () => {
    // iOS rounds an icon's corners itself and shows transparency as black,
    // so the tile reaches every edge: the desktop's computer glyph.
    expect(iconAsset("px-computer")).toEndWith(".svg");
    const folder = await mkdtemp(join(tmpdir(), "yore-ios-icon-"));
    try {
      const catalog = join(folder, "Assets.xcassets");
      await writeIosIconCatalog("px-computer", catalog, required(library, "app-icon: library"));
      const set = join(catalog, "AppIcon.appiconset");
      const contents = JSON.parse(await readFile(join(set, "Contents.json"), "utf8")) as {
        images: { filename: string; idiom: string; platform: string; size: string }[];
      };
      expect(contents.images).toEqual([
        {
          filename: "AppIcon-1024.png",
          idiom: "universal",
          platform: "ios",
          size: "1024x1024",
        },
      ]);
      const kit = await decode();
      const png = await readFile(join(set, "AppIcon-1024.png"));
      const image = required(kit.MakeImageFromEncoded(png), "app-icon: decoded");
      expect([image.width(), image.height()]).toEqual([IOS_ICON_SIZE, IOS_ICON_SIZE]);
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
      const corner = pixel(0, 0);
      expect(corner[3]).toBe(255);
      for (const [x, y] of [
        [IOS_ICON_SIZE - 1, 0],
        [0, IOS_ICON_SIZE - 1],
        [IOS_ICON_SIZE - 1, IOS_ICON_SIZE - 1],
      ] as const)
        expect(pixel(x, y)).toEqual(corner);
      // The glyph's outline crosses the middle row somewhere.
      const row = Array.from({ length: 64 }, (_, i) => pixel(256 + i * 8, 512));
      expect(row.some((p) => p.join() !== corner.join())).toBe(true);
      image.delete();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
  60_000,
);

nativeTest(
  "actool compiles the iOS app icon into the bundle and names it in Info.plist",
  async () => {
    const app = await mkdtemp(join(tmpdir(), "yore-ios-icon-app-"));
    try {
      await writeFile(
        join(app, "Info.plist"),
        '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleName</key><string>Probe</string></dict></plist>',
      );
      await compileIosAppIcon("px-computer", app, required(library, "app-icon: library"), {
        target: "simulator",
        minimumOs: "18.0",
      });
      expect(await readdir(app)).toContain("Assets.car");
      const info = JSON.parse(
        execFileSync("plutil", ["-convert", "json", "-o", "-", join(app, "Info.plist")], {
          encoding: "utf8",
        }),
      ) as Record<string, { CFBundlePrimaryIcon?: { CFBundleIconName?: string } } | string>;
      expect(info["CFBundleName"]).toBe("Probe");
      for (const key of ["CFBundleIcons", "CFBundleIcons~ipad"]) {
        const icons = info[key];
        expect(typeof icons === "object" ? icons.CFBundlePrimaryIcon?.CFBundleIconName : null).toBe(
          "AppIcon",
        );
      }
    } finally {
      await rm(app, { recursive: true, force: true });
    }
  },
  180_000,
);
