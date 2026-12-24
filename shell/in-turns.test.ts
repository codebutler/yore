import { expect, spyOn, test } from "bun:test";
import { inTurns } from "./in-turns.ts";

test("the first call runs at once, and a thousand meanwhile are one run", async () => {
  let runs = 0;
  const run = inTurns(async () => {
    runs++;
    await Bun.sleep(10);
  });
  run();
  expect(runs).toBe(1);
  for (let i = 0; i < 1000; i++) run();
  expect(runs).toBe(1);
  await Bun.sleep(1500);
  expect(runs).toBe(2);
  run();
  expect(runs).toBe(3);
});

test("a run that fails is said, and does not keep the next away", async () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    let runs = 0;
    const run = inTurns(() => {
      runs++;
      return Promise.reject(new Error("no"));
    });
    run();
    run();
    await Bun.sleep(1500);
    expect(runs).toBe(2);
    expect(said).toHaveBeenCalledTimes(2);
  } finally {
    said.mockRestore();
  }
});
