import { expect, test } from "bun:test";
import { createGame } from "./game.ts";
import { chopperFrame, renderRadar } from "./render.ts";

test("Chopper's battlefield frame is the shown state as plain JSON", () => {
  const game = createGame({ difficulty: "tutorial" });
  game.state.missiles.push({ side: "player", x: 240, y: 120, angle: 0.4 });
  game.state.explosions.push({ x: 260, y: 160, r: 20, t: 140 });
  const frame = chopperFrame(game, { x: 100, w: 640, h: 360 }, "player", 320, 180);

  expect(frame).toMatchObject({
    viewSide: "player",
    width: 320,
    height: 180,
    difficulty: "tutorial",
  });
  expect(frame.camera).toEqual({ x: 100, w: 640, h: 360 });
  expect(frame.missiles.at(-1)).toEqual({ x: 240, y: 120, angle: 0.4, side: "player" });
  expect(frame.helicopters.length).toBe(game.state.helicopters.length);
  expect(JSON.parse(JSON.stringify(frame))).toEqual(frame);
});

test("a turret's target crosses as a point", () => {
  const game = createGame({ difficulty: "tutorial" });
  game.state.turrets.push({ x: 50, hp: 10, alive: true, _target: { x: 80, y: 40 } });
  expect(chopperFrame(game, { x: 0, w: 640, h: 360 }).turrets.at(-1)?.target).toEqual([80, 40]);
});

test("Chopper's radar outlines the camera's span last", () => {
  const game = createGame({ difficulty: "tutorial" });
  const radar = renderRadar(game, { x: 0, w: 640 });

  expect(radar).toMatchObject({ width: 320, height: 40, appearance: "plain" });
  const outline = radar.content.at(-1);
  expect(outline).toMatchObject({ kind: "rectangle", y: 1, height: 37, paint: { type: "none" } });
  expect(radar.content.length).toBeGreaterThan(1);
});
