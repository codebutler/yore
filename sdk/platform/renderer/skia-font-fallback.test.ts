import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const read = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../fonts/${name}`, import.meta.url))).buffer;
const vt = read("gf-22.woff2"),
  bitcount = read("gf-02.woff2"),
  symbols = read("NotoSansSymbols-Regular.ttf");

test("ordered native stacks resolve real horizontal arrows without substitutions", () => {
  const missing: number[] = [];
  const primaryOnly = new SkiaText(
    kit,
    { faces: { vt }, stacks: { ui: ["vt"] } },
    { missingGlyphs: ({ codePoint }) => missing.push(codePoint) },
  );
  primaryOnly.measure("←→gyp", { family: "ui", size: 13 });
  expect(missing).toEqual([0x2190, 0x2192]);
  primaryOnly.dispose();

  const text = new SkiaText(kit, {
    faces: { vt, bitcount, symbols },
    stacks: { ui: ["vt", "symbols"], display: ["bitcount", "vt", "symbols"] },
  });
  const surface = requireFixture(
    kit.MakeSurface(260, 380),
    "skia-font-fallback.test.ts:32: expected kit.MakeSurface(260, 380)",
  );
  const paint = new kit.Paint();
  paint.setColor(kit.BLACK);
  try {
    const numeric = text.measure("←→gyp", { family: "ui", size: 13, lineHeight: 1.3 });
    expect(numeric).toMatchObject({ height: 16.890625, baseline: 11 });
    expect(
      text.measure("←→gyp", { family: "ui", size: 13, lineHeight: { unit: "px", value: 16.9 } }),
    ).toEqual(numeric);
    expect(
      text.measure("←→gyp", {
        family: "ui",
        size: 13,
        lineHeight: 1.3,
        italic: true,
        weight: "bold",
      }),
    ).toMatchObject({ height: 16.890625, baseline: 11 });
    expect(
      text.measure("←→Error", { family: "display", size: 20, lineHeight: 1.2 }).width,
    ).toBeGreaterThan(0);
    expect(
      text.measure("a ".repeat(20), { family: "ui", size: 13, lineHeight: 1.3 }, 10),
    ).toMatchObject({ height: 337.8125 });
    text.draw(
      surface.getCanvas(),
      "←→gyp",
      { family: "ui", size: 13, lineHeight: 1.3 },
      0,
      0,
      100,
      paint,
    );
    text.draw(
      surface.getCanvas(),
      "←→Error",
      { family: "display", size: 20, lineHeight: 1.2 },
      0,
      30,
      200,
      paint,
    );
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 260,
          height: 380,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-font-fallback.test.ts:76: expected image.readPixels(0, 0, { width: 260, height: 380, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      );
      expect(
        [...pixels].filter((value, index) => index % 4 === 3 && value > 0).length,
      ).toBeGreaterThan(80);
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});
