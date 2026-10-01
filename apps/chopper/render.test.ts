import { expect, test } from "bun:test";
import { createGame } from "./game.ts";
import { createTheme, renderFrame, renderRadar } from "./render.ts";
import { accentColor, foregroundColor } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

test("Chopper emits a closed battlefield scene", () => {
  const game = createGame({ difficulty: "tutorial" });
  const theme = createTheme(colorPaint(foregroundColor()), accentColor());
  const scene = renderFrame(game, { x: 0, w: 640, h: 360 }, theme, "player");

  expect(scene.length).toBeGreaterThan(0);
  expect(scene.some((primitive) => primitive.type === "rectangle")).toBe(true);
  expect(scene.some((primitive) => primitive.type === "line")).toBe(true);
  expect(scene.every((primitive) => typeof primitive.type === "string")).toBe(true);
});

test("Chopper preserves scaled world geometry and animated details", () => {
  const game = createGame({ difficulty: "tutorial" });
  game.state.helicopters[0].hp = 10;
  game.state.bullets.push({ side: "player", x: 220, y: 100 });
  game.state.missiles.push({ side: "player", x: 240, y: 120, angle: 0.4 });
  game.state.explosions.push({ x: 260, y: 160, r: 20, t: 140 });
  const scene = renderFrame(
    game,
    { x: 100, w: 640, h: 360 },
    createTheme("230 230 230", "180 180 200"),
    "player",
    320,
    180,
  );
  const kinds = scene.map((primitive) => primitive.type);
  expect(kinds).toContain("ellipse");
  expect(kinds).toContain("group");
  expect(kinds).toContain("path");
  const ground = scene.find((primitive) => primitive.type === "line" && primitive.from[1] === 130);
  expect(ground).toBeDefined();
  expect(scene.filter((primitive) => primitive.type === "rectangle").length).toBeGreaterThan(0);
});

test("Chopper radar is a semantic scene value", () => {
  const game = createGame({ difficulty: "tutorial" });
  const theme = createTheme(colorPaint(foregroundColor()), accentColor());
  const radar = renderRadar(game, { x: 0, w: 640 }, theme);

  expect(radar.at(-1)?.type).toBe("path");
  expect(radar.every((primitive) => primitive.type !== "text")).toBe(true);
});
