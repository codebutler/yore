import { expect, test } from "bun:test";
import { createQuitRequests } from "./quit.ts";

test("one quit runs at a time: a request while it runs gets its answer", async () => {
  let runs = 0;
  let answer: (quit: boolean) => void = () => {};
  const quit = createQuitRequests(
    () => {
      runs++;
      return new Promise<boolean>((done) => (answer = done));
    },
    () => {},
  );
  // ⌘Q, then the Dock's Quit (or a logout) while the first quit's prompt is up.
  const first = quit.request();
  const second = quit.request();
  expect(runs).toBe(1);
  answer(false);
  expect(await first).toBe(false);
  expect(await second).toBe(false);
  // Asked again once it has settled, it runs again.
  const third = quit.request();
  expect(runs).toBe(2);
  answer(true);
  expect(await third).toBe(true);
});

test("a quit that fails is reported and counts as cancelled", async () => {
  const reported: unknown[] = [];
  const quit = createQuitRequests(
    () => Promise.reject(new Error("close failed")),
    (error) => {
      reported.push(error);
    },
  );
  expect(await quit.request()).toBe(false);
  expect(reported).toHaveLength(1);
  expect(String(reported[0])).toContain("close failed");
});
