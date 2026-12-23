import { beforeAll, afterAll, expect, test } from "bun:test";
import { RETRO_KEYS } from "./keys.ts";
import { retroSavePath, retroSaveRecords } from "./web-session.ts";
import { bindVfsFolders } from "../../../system/testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

test("battery saves map into /Home/Library/retro/saves and nowhere else", () => {
  expect(retroSavePath("/data/saves/Gambatte/tobu tobu girl.srm")).toBe(
    "/Home/Library/retro/saves/Gambatte/tobu tobu girl.srm",
  );
  expect(retroSavePath("/data/saves/game.srm")).toBe("/Home/Library/retro/saves/game.srm");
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

test("retroSaveRecords names every folder above a save before the save", () => {
  const bytes = new Uint8Array([1]);
  expect(
    retroSaveRecords(
      [
        { path: "mGBA/anguna.srm", bytes },
        { path: "mGBA/other.srm", bytes },
        { path: "top.srm", bytes },
      ],
      5,
    ).map(([key, record]) => [key, record.mode.toString(8), record.contents ? 1 : 0]),
  ).toEqual([
    ["/data/saves/mGBA", "40755", 0],
    ["/data/saves/mGBA/anguna.srm", "100666", 1],
    ["/data/saves/mGBA/other.srm", "100666", 1],
    ["/data/saves/top.srm", "100666", 1],
  ]);
});
