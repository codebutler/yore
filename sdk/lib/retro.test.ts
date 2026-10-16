import { expect, test } from "bun:test";
import { RETRO_KEYS, retroSavePath, retroSaveRecords } from "./retro.ts";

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

test("a relaunch's records put each battery save's folder before the save", () => {
  const bytes = new Uint8Array([1]);
  const records = retroSaveRecords(
    [
      { path: "mGBA/Anguna.srm", bytes },
      { path: "mGBA/Other.srm", bytes },
      { path: "flat.srm", bytes },
    ],
    5,
  );
  expect(records.map(([key, record]) => [key, record.mode])).toEqual([
    ["/data/saves/mGBA", 16877],
    ["/data/saves/mGBA/Anguna.srm", 33206],
    ["/data/saves/mGBA/Other.srm", 33206],
    ["/data/saves/flat.srm", 33206],
  ]);
  expect(records[0][1].contents).toBeNull();
});
