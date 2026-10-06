import { expect, test } from "bun:test";
import { createGame, renderGame } from "./game.ts";
import { SPRITES } from "./sprites.ts";

test("Glider pictures the room's moving parts by sprite name", () => {
  const game = createGame();
  const picture = renderGame(game, 512, 342);

  expect(picture).toMatchObject({ width: 512, height: 342, fade: 0 });
  expect(picture.sprites.some(([name]) => name === "plane")).toBe(true);
  expect(picture.sprites.every(([name]) => SPRITES[name] !== undefined)).toBe(true);
  expect(JSON.parse(JSON.stringify(picture))).toEqual(picture);
});

test("Glider retains facing, vents, and hazard animation values", () => {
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
  const { sprites, dots } = renderGame(game, 512, 342);
  const names = sprites.map(([name]) => name);
  expect(names).toEqual(
    expect.arrayContaining(["vent", "battery", "candleBody", "candleFlame1", "droplet", "outlet"]),
  );
  expect(names).toContain("sparkTip");
  expect(sprites.find(([name]) => name === "plane")?.[3]).toBe(true);
  // Side vent slats, the vent's lift arrows, the outlet's sparks, the balloon.
  expect(dots.length).toBeGreaterThan(10);
});

test("a room cross-fade fades out and back in", () => {
  const game = createGame();
  game.phase = "transitioning";
  game.transT = 50;
  expect(renderGame(game, 512, 342).fade).toBeCloseTo(0.5);
  game.transT = 100;
  expect(renderGame(game, 512, 342).fade).toBeCloseTo(1);
});
