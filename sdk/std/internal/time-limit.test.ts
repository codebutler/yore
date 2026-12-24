import { expect, test } from "bun:test";
import { withinTime } from "./time-limit.ts";

const late = () => new Error("late");

test("an attempt that ignores its signal still ends, and what it makes is discarded", async () => {
  const making = Promise.withResolvers<string>();
  const discarded: string[] = [];
  const outcome = withinTime(() => making.promise, {
    ms: 5,
    late,
    discard: (made) => discarded.push(made),
  });
  expect(await outcome.catch(String)).toBe("Error: late");
  expect(discarded).toEqual([]);
  making.resolve("connection");
  await Promise.resolve();
  expect(discarded).toEqual(["connection"]);
});

test("an attempt that fails after its time raises nothing", async () => {
  const making = Promise.withResolvers<string>();
  const outcome = withinTime(() => making.promise, { ms: 5, late, discard: () => {} });
  expect(await outcome.catch(String)).toBe("Error: late");
  // An error nobody catches would fail the run.
  making.reject(new Error("refused"));
  await new Promise((resolve) => setTimeout(resolve, 5));
});

test("one that is made or fails in time is not told to stop", async () => {
  const signals: AbortSignal[] = [];
  const attempt = (outcome: Promise<string>) =>
    withinTime(
      (signal) => {
        signals.push(signal);
        return outcome;
      },
      { ms: 5, late, discard: () => expect.unreachable() },
    ).catch(String);
  expect(await attempt(Promise.resolve("connection"))).toBe("connection");
  expect(await attempt(Promise.reject(new Error("refused")))).toBe("Error: refused");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(signals.map(({ aborted }) => aborted)).toEqual([false, false]);
});
