import { expect, test } from "bun:test";
import { orGivenUp, reachFolder, type ReachView } from "./reach-folder.ts";

const TIMES = { quiet: 5, between: 5 };
const after = <T>(ms: number, what: T) =>
  new Promise<T>((done) => {
    setTimeout(() => {
      done(what);
    }, ms);
  });

function setup(choose: ReachView["away"], closed = new AbortController().signal) {
  const said: string[] = [];
  const view: ReachView = {
    closed,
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
    closed: new AbortController().signal,
    opening(onCancel) {
      onCancel();
      return () => {};
    },
    away: never,
  };
  expect(await reachFolder(() => after(40, true), cancelled, TIMES)).toBe(false);
});

test("nothing is shown any more once the window it was for is closed", async () => {
  const opening = new AbortController();
  const waits = setup(never, opening.signal);
  const reached = reachFolder(() => new Promise<boolean>(() => {}), waits.view, TIMES);
  await after(20, null);
  opening.abort();
  expect(await reached).toBe(false);
  expect(waits.said).toEqual(["opening", "closed"]);

  const away = new AbortController();
  const asks = setup(() => new Promise(() => {}), away.signal);
  const asked = reachFolder(() => Promise.resolve(false), asks.view, TIMES);
  await after(20, null);
  away.abort();
  expect(await asked).toBe(false);
  expect(asks.said).toEqual(["away"]);
});

test("what takes a while is said to go on, and may be given up", async () => {
  const said: string[] = [];
  const opening = () => {
    said.push("opening");
    return () => void said.push("closed");
  };
  expect(await orGivenUp(Promise.resolve("here"), opening, 5)).toEqual({ answer: "here" });
  expect(said).toEqual([]);
  expect(await orGivenUp(after(40, "late"), opening, 5)).toEqual({ answer: "late" });
  expect(said).toEqual(["opening", "closed"]);
  // What goes wrong is heard, and nothing stays on the screen.
  await expect(orGivenUp(Promise.reject(new Error("no")), opening, 5)).rejects.toThrow("no");
  const cancel = (onCancel: () => void) => {
    onCancel();
    return () => void said.push("gone");
  };
  expect(await orGivenUp(after(40, "late"), cancel, 5)).toBeNull();
  expect(said.at(-1)).toBe("gone");
});
