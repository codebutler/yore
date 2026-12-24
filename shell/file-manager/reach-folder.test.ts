import { expect, test } from "bun:test";
import { reachFolder, type ReachView } from "./reach-folder.ts";

const TIMES = { quiet: 5, between: 5 };
const after = <T>(ms: number, what: T) =>
  new Promise<T>((done) => {
    setTimeout(() => {
      done(what);
    }, ms);
  });

function setup(choose: ReachView["away"]) {
  const said: string[] = [];
  const view: ReachView = {
    opening() {
      said.push("opening");
      return () => said.push("closed");
    },
    away(isBack) {
      said.push("away");
      return choose(isBack);
    },
  };
  return { said, view };
}
const never = () => Promise.reject(new Error("nobody should be asked"));

test("a folder that answers late is opened, and never called away", async () => {
  const { said, view } = setup(never);
  expect(await reachFolder(() => after(40, true), view, TIMES)).toBe(true);
  expect(said).toEqual(["opening", "closed"]);
  const soon = setup(never);
  expect(await reachFolder(() => Promise.resolve(true), soon.view, TIMES)).toBe(true);
  expect(soon.said).toEqual([]);
});

test("one that comes back behind the message is opened, and the message goes", async () => {
  let tries = 0;
  const { said, view } = setup(
    (isBack) =>
      new Promise((resolve) => {
        isBack.addEventListener("abort", () => {
          resolve(false);
        });
      }),
  );
  expect(await reachFolder(() => Promise.resolve(++tries > 3), view, TIMES)).toBe(true);
  expect(said).toEqual(["away"]);
});

test("the user has it tried again, or leaves it", async () => {
  const wants = [true, false];
  const { said, view } = setup(() => Promise.resolve(wants.shift() ?? false));
  expect(await reachFolder(() => Promise.resolve(false), view, TIMES)).toBe(false);
  expect(said).toEqual(["away", "away"]);
  const cancelled: ReachView = {
    opening(onCancel) {
      onCancel();
      return () => {};
    },
    away: never,
  };
  expect(await reachFolder(() => after(40, true), cancelled, TIMES)).toBe(false);
});
