import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createNativeSkia } from "./ffi.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest(
  "resolved document bold faces paint independently of the inherited bitmap role",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "rich-font-paint.test.ts:13: expected library"),
      undefined,
      { systemFontFallback: true },
    );
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)),
    ).buffer;
    const text = new SkiaText(owner.kit, singleFaceFontAssets({ ui: face, mono: face }));
    const shapes: Awaited<ReturnType<SkiaText["editingLayoutAsync"]>>[] = [];
    try {
      const family = text.resolveFontFamily("Times New Roman");
      expect(family).not.toBeNull();
      expect(text.resolveFontFamily("Yore Missing Family 684ac")).toBeNull();
      expect(text.resolveFontFamily("Times New Roman")).toBe(family);
      const pixels = (shape: (typeof shapes)[number]) => {
        const surface = requireFixture(
          owner.kit.MakeSurface(180, 60),
          "rich-font-paint.test.ts:25: expected owner.kit.MakeSurface(180, 60)",
        );
        try {
          surface.getCanvas().clear(owner.kit.WHITE);
          shape.draw(surface.getCanvas(), 0, 0);
          return surface.getCanvas().readPixels(0, 0, {
            width: 180,
            height: 60,
            colorType: owner.kit.ColorType.RGBA_8888,
            alphaType: owner.kit.AlphaType.Unpremul,
            colorSpace: owner.kit.ColorSpace.SRGB,
          });
        } finally {
          surface.dispose();
        }
      };
      for (const inline of [false, true]) {
        const pair = [];
        for (const role of ["ui", "mono"] as const) {
          const shape = await text.editingLayoutAsync({
            value: "Bold face",
            style: {
              family: role,
              fontFamilies: requireFixture(family, "rich-font-paint.test.ts:45: expected family"),
              size: 24,
              weight: inline ? 400 : 700,
            },
            width: 180,
            color: owner.kit.BLACK,
            styled: inline
              ? {
                  state: {
                    text: "Bold face\u200b",
                    links: [],
                    ranges: [
                      {
                        start: 0,
                        end: 9,
                        format: {
                          fontFamilies: requireFixture(
                            family,
                            "rich-font-paint.test.ts:53: expected family",
                          ),
                          weight: 700,
                        },
                      },
                    ],
                  },
                }
              : null,
          });
          shapes.push(shape);
          pair.push(pixels(shape));
        }
        expect(pair[0]).not.toBeNull();
        expect(
          Array.from(requireFixture(pair[0], "rich-font-paint.test.ts:62: expected pair[0]")).some(
            (channel) => channel !== 255,
          ),
        ).toBe(true);
        expect(pair[0]).toEqual(pair[1]);
      }
    } finally {
      shapes.forEach((shape) => {
        shape.dispose();
      });
      await text.layoutsSettled();
      text.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);
