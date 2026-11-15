import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { loadOnceUntilFailure } from "./load-once.ts";

test("a load runs once and its result is shared", async () => {
  let runs = 0;
  const get = loadOnceUntilFailure(() => fixturePromise(() => ++runs));
  expect(await Promise.all([get(), get()])).toEqual([1, 1]);
  expect(await get()).toBe(1);
  expect(runs).toBe(1);
});

test("a failed load is forgotten: the next call tries again", async () => {
  let runs = 0;
  const get = loadOnceUntilFailure(() => {
    return fixturePromise(() => {
      if (++runs === 1) throw new Error("no kit");
      return "kit";
    });
  });
  {
    expect(get()).rejects.toThrow("no kit");
    await Promise.resolve();
  }
  expect(await get()).toBe("kit");
  expect(await get()).toBe("kit");
  expect(runs).toBe(2);
});
