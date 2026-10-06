import { expect, test } from "bun:test";
import { lcdScene } from "./render.ts";
import { newEggState } from "./state.ts";
import { rgbColor } from "../../sdk/gui/toolkit.ts";

const INK = rgbColor(34, 34, 34);

test("Egg LCD produces bounded fixed-colour rectangles", () => {
  const scene = lcdScene(newEggState(0), 0);

  expect(scene.length).toBeGreaterThan(0);
  expect(scene[0]).toMatchObject({ x: 0, y: 0, width: 6, height: 6 });
  for (const rect of scene) {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(48);
    expect(rect.y + rect.height).toBeLessThanOrEqual(32);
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

  expect(scene).toContainEqual({ x: 0, y: 8, width: 1, height: 1, color: INK });
  expect(scene).toContainEqual({ x: 47, y: 23, width: 1, height: 1, color: INK });
});
