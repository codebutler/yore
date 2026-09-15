#!/usr/bin/env bun
// Actual CPU rendering; no browser, display server, network, or global shims.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";

assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");
const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = kit.Typeface.MakeFreeTypeFaceFromData(
  await readFile(new URL("../../fonts/gf-22.woff2", import.meta.url)),
);
assert.ok(face, "application VT323 face must load");
const font = new kit.Font(face, 20);
const paint = new kit.Paint();
const surface = kit.MakeSurface(240, 80);
assert.ok(surface, "CPU surface must exist");
let image;
try {
  const text = "0123456789 ± ÷ × − Error";
  assert.ok(
    [...font.getGlyphIDs(text)].every((id) => id !== 0),
    "required glyph coverage",
  );
  const canvas = surface.getCanvas();
  canvas.clear(kit.BLACK);
  paint.setColor(kit.WHITE);
  canvas.drawText(text, 8, 40, paint, font);
  surface.flush();
  image = surface.makeImageSnapshot();
  const rgba = image.readPixels(0, 0, {
    width: 240,
    height: 80,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  });
  assert.ok(rgba);
  let painted = 0;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 0) painted++;
  assert.ok(painted > 100, "text must paint visible pixels, not just produce a PNG");
  const png = image.encodeToBytes();
  assert.ok(png?.length);
  if (process.argv[2]) await writeFile(process.argv[2], png);
  console.log(
    JSON.stringify({
      canvasKit: "0.42.0",
      paintedPixels: painted,
      pngBytes: png.length,
      browserGlobals: false,
    }),
  );
} finally {
  image?.delete();
  surface.dispose();
  paint.delete();
  font.delete();
  face.delete();
}
