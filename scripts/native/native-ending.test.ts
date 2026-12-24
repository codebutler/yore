import { expect, test } from "bun:test";
import { fixturePromise, rejection } from "../../sdk/std/testing/promise.ts";
import { endingStep, letGo, watchExit } from "./native-ending.ts";

const never = () => new Promise<void>(() => {});

test("a quit goes on without a thread that does not end, and keeps a release's own failure", async () => {
  await letGo("a thread", never, 1)();
  const failure = new Error("teardown");
  expect(await rejection(letGo("a thread", () => Promise.reject(failure), 60_000)())).toBe(failure);
  const released: string[] = [];
  await letGo("a thread", () => {
    released.push("a thread");
  })();
  expect(released).toEqual(["a thread"]);
});

test("a step that takes long is named, and waited for all the same", async () => {
  const said: string[] = [];
  let save!: () => void;
  const saved = new Promise<void>((resolve) => {
    save = resolve;
  });
  const order: string[] = [];
  const step = endingStep(
    function savesDocuments() {
      return saved;
    },
    1,
    (message) => {
      said.push(message);
    },
  ).then(() => {
    order.push("step over");
  });
  while (!said.length) await Bun.sleep(1);
  expect(said.join()).toContain("savesDocuments");
  order.push("saved");
  save();
  await step;
  expect(order).toEqual(["saved", "step over"]);
  await endingStep(
    () => fixturePromise(() => undefined),
    60_000,
    (message) => {
      said.push(message);
    },
  );
  expect(said).toHaveLength(1);
});

test("a process that does not end by itself ends with its session's status", async () => {
  expect(
    await new Promise<number>((done) => {
      watchExit(0, done, 1);
      // Its own timer keeps no process running.
      setTimeout(() => {
        done(-1);
      }, 1000);
    }),
  ).toBe(0);
});
