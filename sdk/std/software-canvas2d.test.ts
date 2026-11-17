import { required as requiredFixtureValue } from "./testing/required.ts";
import { expect, test } from "bun:test";
import { SoftwareCanvas } from "./software-canvas2d.ts";

test("software Canvas2D clips v86 dirty image writes without changing source ownership", () => {
  const canvas = new SoftwareCanvas(2, 2);
  const context = requiredFixtureValue(
    canvas.getContext("2d"),
    'software Canvas2D clips v86 dirty image writes without changing source ownership requires canvas.getContext("2d")',
  );
  const image = context.createImageData(2, 2);
  image.data.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]);
  context.putImageData(image, -1, 0, 1, 0, 1, 2);
  expect([...context.getImageData(0, 0, 1, 2).data]).toEqual([0, 255, 0, 255, 255, 255, 0, 255]);
  expect(Array.from(image.data.slice(4, 8))).toEqual([0, 255, 0, 255]);
});

test("software Canvas2D preserves text glyph alpha through destination-in and scaling", () => {
  const glyph = new SoftwareCanvas(2, 1);
  const glyphContext = requiredFixtureValue(
    glyph.getContext("2d"),
    'software Canvas2D preserves text glyph alpha through destination-in and scaling requires glyph.getContext("2d")',
  );
  const mask = glyphContext.createImageData(2, 1);
  mask.data.set([255, 255, 255, 255, 255, 255, 255, 0]);
  glyphContext.putImageData(mask, 0, 0);

  const colored = new SoftwareCanvas(2, 1);
  const coloredContext = requiredFixtureValue(
    colored.getContext("2d"),
    'software Canvas2D preserves text glyph alpha through destination-in and scaling requires colored.getContext("2d")',
  );
  coloredContext.fillStyle = "#336699";
  coloredContext.fillRect(0, 0, 2, 1);
  coloredContext.globalCompositeOperation = "destination-in";
  coloredContext.drawImage(glyph, 0, 0);

  const screen = new SoftwareCanvas(4, 1);
  const screenContext = requiredFixtureValue(
    screen.getContext("2d"),
    'software Canvas2D preserves text glyph alpha through destination-in and scaling requires screen.getContext("2d")',
  );
  screenContext.drawImage(colored, 0, 0, 2, 1, 0, 0, 4, 1);
  expect([...screen.pixels()]).toEqual([
    51, 102, 153, 255, 51, 102, 153, 255, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  screen.width = 4;
  expect(screen.pixels().every((byte) => byte === 0)).toBe(true);
});

test("software Canvas2D clips and inverts Wine caret pixels without altering neighbors", () => {
  const canvas = new SoftwareCanvas(3, 1);
  const context = requiredFixtureValue(
    canvas.getContext("2d"),
    'software Canvas2D clips and inverts Wine caret pixels without altering neighbors requires canvas.getContext("2d")',
  );
  context.fillStyle = "#123456";
  context.fillRect(0, 0, 3, 1);
  context.save();
  context.beginPath();
  context.rect(1, 0, 1, 1);
  context.clip();
  context.globalCompositeOperation = "difference";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 3, 1);
  context.restore();
  context.beginPath();
  context.rect(0, 0, 1, 1);
  context.clip();
  expect([...canvas.pixels()]).toEqual([18, 52, 86, 255, 237, 203, 169, 255, 18, 52, 86, 255]);
});

test("software Canvas2D translates a guest view before clipping and blitting", () => {
  const source = new SoftwareCanvas(1, 1);
  requiredFixtureValue(
    source.getContext("2d"),
    'software Canvas2D translates a guest view before clipping and blitting requires source.getContext("2d")',
  ).fillStyle = "#abcdef";
  requiredFixtureValue(
    source.getContext("2d"),
    'software Canvas2D translates a guest view before clipping and blitting requires source.getContext("2d")',
  ).fillRect(0, 0, 1, 1);
  const target = new SoftwareCanvas(2, 1);
  const context = requiredFixtureValue(
    target.getContext("2d"),
    'software Canvas2D translates a guest view before clipping and blitting requires target.getContext("2d")',
  );
  context.setTransform(1, 0, 0, 1, -1, 0);
  context.drawImage(source, 2, 0);
  expect([...target.pixels()]).toEqual([0, 0, 0, 0, 171, 205, 239, 255]);
});
