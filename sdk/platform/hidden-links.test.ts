import { expect, test } from "bun:test";
import { isBelow, mayHoldPrograms } from "./hidden-links.ts";

test("programs may be where .games leads, and where no other hidden link does", () => {
  const holds = (name: string, to: string) => mayHoldPrograms(name, to, "/home/ann");
  expect(holds(".games", "/mnt/games")).toBe(true);
  expect(holds(".games", "/home/anna/games")).toBe(true);
  for (const to of ["/home/ann", "/home/ann/Games", "/mnt/.config", "/mnt/bob/.local/games"])
    expect([to, holds(".games", to)]).toEqual([to, false]);
  for (const name of [".ssh", ".config", ".wine", ".anything", ".games2", "games"])
    expect([name, holds(name, "/mnt/games")]).toEqual([name, false]);
});

test("below a place is neither the place nor something hidden there", () => {
  expect(isBelow("/mnt/games", "/mnt/games/Keen/data")).toBe(true);
  for (const dir of ["/mnt/games", "/mnt/games2/Keen", "/mnt", "/mnt/games/.x/Keen"])
    expect([dir, isBelow("/mnt/games", dir)]).toEqual([dir, false]);
});
