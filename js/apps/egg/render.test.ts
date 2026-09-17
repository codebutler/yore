import { expect, test } from "bun:test";
import { lcdScene } from "./render.ts";
import { newEggState } from "./state.ts";

test("Egg LCD produces bounded closed rectangle primitives", () => {
  const scene = lcdScene(newEggState(0), 0);

  expect(scene.length).toBeGreaterThan(0);
  expect(scene[0]).toMatchObject({ type: "rectangle", origin: [0, 0], size: [6, 6] });
  for (const primitive of scene) {
    expect(primitive.type).toBe("rectangle");
    if (primitive.type !== "rectangle") continue;
    const [x, y] = primitive.origin;
    const [width, height] = primitive.size;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(48);
    expect(y + height).toBeLessThanOrEqual(32);
  }
});

test("Egg LCD keeps the lights-off checkerboard in semantic scene data", () => {
  const state = {
    ...newEggState(0),
    stage: "baby",
    species: "blob",
    asleep: true,
    lightsOn: false,
  };
  const scene = lcdScene(state, 0);

  expect(scene).toContainEqual({
    type: "rectangle",
    origin: [0, 8],
    size: [1, 1],
    fill: { rgb: [34, 34, 34], opacity: 1 },
  });
  expect(scene).toContainEqual({
    type: "rectangle",
    origin: [47, 23],
    size: [1, 1],
    fill: { rgb: [34, 34, 34], opacity: 1 },
  });
});
