import { expect, test } from "bun:test";
import { RETRO_KEYS, retroSavePath } from "./retro.ts";

test("battery saves map into /Home/Library/Retro/saves and nowhere else", () => {
  expect(retroSavePath("/data/saves/Gambatte/tobu tobu girl.srm")).toBe(
    "/Home/Library/Retro/saves/Gambatte/tobu tobu girl.srm",
  );
  expect(retroSavePath("/data/saves/game.srm")).toBe("/Home/Library/Retro/saves/game.srm");
  expect(retroSavePath("/data/saves/../escape")).toBeNull();
  expect(retroSavePath("/data/saves/")).toBeNull();
  expect(retroSavePath("/1-quick.state")).toBeNull();
});

test("the keyboard layout covers the RetroPad once per button", () => {
  const indices = Object.values(RETRO_KEYS);
  expect(new Set(indices).size).toBe(indices.length);
  expect(RETRO_KEYS.Enter).toBe(3);
  expect(RETRO_KEYS.ArrowRight).toBe(7);
});
