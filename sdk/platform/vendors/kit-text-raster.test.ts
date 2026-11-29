import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { installSoftwareTextRaster, SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { loadKitTextRaster, parseCssFont } from "./kit-text-raster.ts";

test("CSS font shorthand maps onto the bundled faces", () => {
  expect(parseCssFont("Bold 20px arial")).toEqual({ bold: true, size: 20, family: "sans" });
  expect(parseCssFont("16px Courier New")).toEqual({ bold: false, size: 16, family: "mono" });
  expect(parseCssFont("12px serif")).toEqual({ bold: false, size: 12, family: "serif" });
});

test("software canvases draw and measure text through the installed raster", async () => {
  const raster = await loadKitTextRaster(new URL("../../../", import.meta.url).href);
  installSoftwareTextRaster(raster);
  try {
    const canvas = new SoftwareCanvas(80, 30);
    const context = requireFixture(
      canvas.getContext("2d"),
      'kit-text-raster.test.ts:16: expected canvas.getContext("2d")',
    );
    context.font = "20px arial";
    context.textBaseline = "top";
    context.fillStyle = "#ff0000";
    const wide = context.measureText("WWW").width;
    expect(wide).toBeGreaterThan(context.measureText("iii").width);
    context.fillText("Hi", 2, 2);
    const pixels = canvas.pixels();
    let inked = 0;
    let lowest = 0;
    for (let y = 0; y < 30; y++)
      for (let x = 0; x < 80; x++) {
        const at = (y * 80 + x) * 4;
        if (pixels[at + 3] > 128) {
          inked++;
          lowest = y;
          expect(pixels[at]).toBe(255);
        }
      }
    expect(inked).toBeGreaterThan(30);
    // A 20px cap height under a "top" baseline lands well inside the canvas.
    expect(lowest).toBeLessThan(24);
  } finally {
    installSoftwareTextRaster(null);
  }
});
