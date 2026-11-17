import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { recordPicture } from "../../sdk/gui/canvas-surface.ts";
import { FILTERS, OUTPUT_HEIGHT, OUTPUT_WIDTH, paintNoBg, sample } from "./filters.ts";

/** A 4×2 frame: its left half black, its right half white. */
function halves() {
  const data = new Uint8Array(4 * 2 * 4);
  for (let y = 0; y < 2; y++)
    for (let x = 0; x < 4; x++)
      data.set(x < 2 ? [0, 0, 0, 255] : [255, 255, 255, 255], (y * 4 + x) * 4);
  return { width: 4, height: 2, data };
}

test("sampling averages each cell, mirrored like a preview", () => {
  // Two cells across: the first takes the frame's right (white) half.
  expect(Array.from(sample(halves(), 2, 1))).toEqual([255, 255, 255, 0, 0, 0]);
  // One cell averages everything.
  expect(Array.from(sample(halves(), 1, 1))).toEqual([127, 127, 127]);
});

test("every filter paints a picture that fits the output, and NO BG composites over it", () => {
  const frame = { width: 320, height: 240, data: new Uint8Array(320 * 240 * 4).fill(200) };
  for (const filter of FILTERS) {
    let at = null as ReturnType<(typeof filter)["paint"]> | null;
    const picture = recordPicture(OUTPUT_WIDTH, OUTPUT_HEIGHT, (painter) => {
      at = filter.paint(painter, frame, 96);
      paintNoBg(painter, { width: 2, height: 2, data: new Uint8Array(16).fill(255) }, at);
    });
    expect(picture[0]).toMatchObject({ op: "clear" });
    expect(
      requiredFixtureValue(
        at,
        "every filter paints a picture that fits the output, and NO BG composites over it requires at",
      ).x,
    ).toBeGreaterThanOrEqual(0);
    expect(
      requiredFixtureValue(
        at,
        "every filter paints a picture that fits the output, and NO BG composites over it requires at",
      ).y,
    ).toBeGreaterThanOrEqual(0);
    expect(
      requiredFixtureValue(
        at,
        "every filter paints a picture that fits the output, and NO BG composites over it requires at",
      ).x +
        requiredFixtureValue(
          at,
          "every filter paints a picture that fits the output, and NO BG composites over it requires at",
        ).width,
    ).toBeLessThanOrEqual(OUTPUT_WIDTH + 1e-9);
    expect(
      requiredFixtureValue(
        at,
        "every filter paints a picture that fits the output, and NO BG composites over it requires at",
      ).y +
        requiredFixtureValue(
          at,
          "every filter paints a picture that fits the output, and NO BG composites over it requires at",
        ).height,
    ).toBeLessThanOrEqual(OUTPUT_HEIGHT + 1e-9);
    // The mask is drawn last-but-one with destinationIn, then the green behind.
    const ops = picture.map((c) => c.op);
    expect(ops.at(-1)).toBe("drawRect");
    expect(ops.lastIndexOf("drawPixels")).toBeGreaterThan(-1);
    if (filter.id === "ascii")
      expect(ops.filter((op) => op === "drawText").length).toBeGreaterThan(100);
    else expect(ops).toContain("drawPixels");
  }
});
