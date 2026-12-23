import { expect, test } from "bun:test";
import { playFirst, shuffled, type SaverMayStart } from "./choose.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function plays(rows: Record<string, SaverMayStart>, wanted = () => true) {
  const played: string[] = [];
  playFirst(
    Object.keys(rows),
    (id) => rows[id],
    wanted,
    (id) => played.push(id),
  );
  return played;
}

test("a saver with nothing to ask plays at once", () => {
  expect(plays({ pipes: undefined, stars: undefined })).toEqual(["pipes"]);
});

test("one that would ask, was refused or fails is passed over, and is never asked", async () => {
  const asked: boolean[] = [];
  const no = (ask: boolean) => {
    asked.push(ask);
    return Promise.resolve(false);
  };
  const played = plays({
    made: no,
    broken: () => Promise.reject(new Error("its file is gone")),
    pipes: undefined,
  });
  expect(played).toEqual([]);
  await settle();
  expect(played).toEqual(["pipes"]);
  expect(asked).toEqual([false]);
});

test("a made saver the user allowed plays", async () => {
  const played = plays({ made: () => Promise.resolve(true), pipes: undefined });
  await settle();
  expect(played).toEqual(["made"]);
});

test("nothing plays once the user is back", async () => {
  const played = plays({ made: () => Promise.resolve(true), pipes: undefined }, () => false);
  await settle();
  expect(played).toEqual([]);
});

test("a shuffle keeps every saver", () => {
  expect(shuffled(["a", "b", "c", "d"]).toSorted()).toEqual(["a", "b", "c", "d"]);
  expect(shuffled(["a", "b", "c"], () => 0)).toEqual(["b", "c", "a"]);
});
