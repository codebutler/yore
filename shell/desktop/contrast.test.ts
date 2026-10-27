import { expect, test } from "bun:test";
import { lightInkForPicture } from "./contrast.ts";

test("picture contrast follows the image region beneath each desktop icon", () => {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      const offset = (y * 4 + x) * 4;
      data.fill(x < 2 ? 20 : 235, offset, offset + 3);
      data[offset + 3] = 255;
    }
  const image = { width: 4, height: 4, data };
  const viewport = { width: 400, height: 400 };
  const fallback = [220, 230, 240] as const;
  const ink = [40, 70, 125] as const;
  expect(
    lightInkForPicture(
      image,
      "stretch",
      viewport,
      { left: 20, top: 160, width: 80, height: 60 },
      fallback,
      ink,
    ),
  ).toBe(true);
  expect(
    lightInkForPicture(
      image,
      "stretch",
      viewport,
      { left: 300, top: 160, width: 80, height: 60 },
      fallback,
      ink,
    ),
  ).toBe(false);
});

test("a fitted picture's margins use the desktop background contrast", () => {
  const image = { width: 4, height: 2, data: new Uint8ClampedArray(4 * 2 * 4) };
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  const viewport = { width: 400, height: 400 };
  const fallback = [220, 230, 240] as const;
  const ink = [40, 70, 125] as const;
  expect(
    lightInkForPicture(
      image,
      "fit",
      viewport,
      { left: 160, top: 10, width: 80, height: 60 },
      fallback,
      ink,
    ),
  ).toBe(false);
  expect(
    lightInkForPicture(
      image,
      "fit",
      viewport,
      { left: 160, top: 160, width: 80, height: 60 },
      fallback,
      ink,
    ),
  ).toBe(true);
});
