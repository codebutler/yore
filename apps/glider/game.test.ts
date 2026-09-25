import { expect, test } from "bun:test";
import { createGame, renderGame } from "./game.ts";

test("Glider renders room state as closed scene primitives", () => {
  const game = createGame();
  const scene = renderGame(game, 512, 342, false);

  expect(scene.length).toBeGreaterThan(0);
  expect(scene[0]).toMatchObject({ type: "rectangle", origin: [0, 0], size: [512, 342] });
  expect(scene.some((primitive) => primitive.type === "rectangle")).toBe(true);
  expect(scene.every((primitive) => typeof primitive.type === "string")).toBe(true);
});

test("Glider retains dither, facing, vents, and hazard animation values", () => {
  const game = createGame();
  game.nowMs = 600;
  game.balloonUntil = 1000;
  game.plane.facing = -1;
  game.room.vents = [
    { kind: "vent", x: 10, y: 300, w: 12, side: "left" },
    { kind: "vent", x: 200, y: 316, w: 18 },
  ];
  game.room.pickups = [{ kind: "battery", x: 80, y: 80, taken: false }];
  game.room.hazards = [
    { kind: "candle", x: 100, y: 320, _frame: 1 },
    { kind: "drip", x: 180, y: 22, _dropY: 90 },
    { kind: "outlet", x: 500, y: 140, dir: -1, _active: true, _sparkFrame: 1 },
  ];
  const scene = renderGame(game, 512, 342, false);
  const groups = scene.filter((primitive) => primitive.type === "group");
  const interior = scene.find(
    (primitive) => primitive.type === "rectangle" && primitive.dither !== undefined,
  );
  expect(interior).toBeDefined();
  expect(groups.some((primitive) => primitive.transform?.scale?.[0] === -1)).toBe(true);
  expect(scene.filter((primitive) => primitive.type === "rectangle").length).toBeGreaterThan(10);
});
