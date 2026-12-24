import { expect, test } from "bun:test";
import { waitInSight, type QuitWaitTimes } from "./quit-wait.ts";

const TIMES = { quietMs: 40, endingMs: 40, nothingMs: 40, lookMs: 5 };
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A save that goes on, and what the user sees of it. */
function setup(file: string | null = "“Letter”", times: Partial<QuitWaitTimes> = {}) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const state = {
    file,
    isAwaited: true,
    seen: [] as string[],
    press: () => {},
    givenUp: 0,
    isSessionEnding: false,
    told: [] as (string | null)[],
  };
  const waited = waitInSight(
    {
      done: promise,
      saving: () => state.file,
      giveUp: () => {
        state.givenUp++;
        resolve();
      },
      isAwaited: () => state.isAwaited,
      isSessionEnding: () => state.isSessionEnding,
      tell: (saved) => void state.told.push(saved),
      show: (text, giveUp) => {
        state.seen.push(text);
        state.press = giveUp;
        return {
          setMessage: (next) => void state.seen.push(next),
          close: () => void state.seen.push("closed"),
        };
      },
    },
    { ...TIMES, ...times },
  );
  return { state, waited, end: resolve };
}
const until = async (isSo: () => boolean) => {
  while (!isSo()) await later(1);
};

test("a save that ends soon shows nothing", async () => {
  const { state, waited, end } = setup();
  await later(10);
  end();
  await waited;
  expect(state.seen).toEqual([]);
});

test("one that takes long is named, and the window closes when it is done", async () => {
  const { state, waited, end } = setup();
  await until(() => state.seen.length === 1);
  state.file = "“Budget”";
  await until(() => state.seen.length === 2);
  end();
  await waited;
  expect(state.seen).toEqual(["Still saving “Letter”.", "Still saving “Budget”.", "closed"]);
  expect(state.givenUp).toBe(0);
});

test("its button ends the wait", async () => {
  const { state, waited } = setup();
  await until(() => state.seen.length === 1);
  state.press();
  await waited;
  expect(state.givenUp).toBe(1);
});

test("without a file to store it does not wait long, and says nothing", async () => {
  const { state, waited } = setup(null);
  await waited;
  expect(state).toMatchObject({ seen: [], givenUp: 1 });
});

test("nobody is told while the program is still in use", async () => {
  const { state, waited, end } = setup();
  state.isAwaited = false;
  await later(100);
  expect(state).toMatchObject({ seen: [], givenUp: 0 });
  state.isAwaited = true;
  await until(() => state.seen.length === 1);
  state.isAwaited = false;
  await until(() => state.seen.length === 2);
  expect(state.seen[1]).toBe("closed");
  end();
  await waited;
});

test("while the session ends the window comes sooner, and the desktop hears of the file at once", async () => {
  const { state, waited, end } = setup("“Letter”", { quietMs: 60_000 });
  expect(state.told).toEqual(["“Letter”"]);
  await later(60);
  expect(state.seen).toEqual([]);
  state.isSessionEnding = true;
  await until(() => state.seen.length === 1);
  end();
  await waited;
  expect(state.told.at(-1)).toBeNull();
});
