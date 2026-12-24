import { beforeEach, expect, test } from "bun:test";
import type { NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import { createProgramQuestions, type ProgramQuestions } from "./program-questions.ts";

const SPY = { app: "spy", name: "Spy" };
const NAMELESS = { app: "", name: "Another program" };
const live = () => new AbortController().signal;

let questions: ProgramQuestions;
let time: number;
let refused: Set<string>;
/** What each question offered, in the order they came. */
let offered: (NeverAgain | undefined)[];

beforeEach(() => {
  time = 0;
  refused = new Set();
  offered = [];
  questions = createProgramQuestions({
    saved: {
      never: (app) => Promise.resolve(refused.has(app)),
      refuse({ app }) {
        refused.add(app);
        return Promise.resolve();
      },
    },
    now: () => time,
  });
});

const ask = <T>(answer: T | false | null, program = SPY) =>
  questions.ask<T>(program, live(), (neverAgain) => {
    offered.push(neverAgain);
    return Promise.resolve(answer);
  });

test("a program has one question open at a time, and another program its own", async () => {
  const order: string[] = [];
  const answers: ((yes: boolean) => void)[] = [];
  const open = (name: string, program = SPY) =>
    questions.ask(program, live(), () => {
      order.push(name);
      return new Promise<boolean>((resolve) => {
        answers.push(resolve);
      });
    });
  const first = open("first");
  const second = open("second");
  void open("other", { app: "other", name: "Other" });
  await Bun.sleep(0);
  expect([...order].sort()).toEqual(["first", "other"]);
  for (const answer of answers.splice(0)) answer(true);
  expect(await first).toBe(true);
  await Bun.sleep(0);
  expect(order.at(-1)).toBe("second");
  answers[0]?.(false);
  expect(await second).toBe(false);
});

test("after a no the next one offers not to be asked again, and a yes forgets it", async () => {
  expect(await ask(false)).toBe(false);
  expect(await ask("yes")).toBe("yes");
  await ask(false);
  expect(offered.map(Boolean)).toEqual([false, true, false]);
});

test("after some in a row nobody is asked for a while", async () => {
  for (let turn = 0; turn < 3; turn++) expect(await ask(false)).toBe(false);
  expect(await ask("yes")).toBeNull();
  expect(offered).toHaveLength(3);
  // Another program is not the one that asked.
  expect(await ask("yes", { app: "other", name: "Other" })).toBe("yes");
  time = 5 * 60_000;
  // They need not wait for another no to be rid of it.
  expect(await ask(false)).toBe(false);
  expect(offered.at(-1)).toBeDefined();
  expect(await ask("yes")).toBe("yes");
  expect(await ask("yes")).toBe("yes");
  expect(offered.at(-1)).toBeUndefined();
});

test("a question its program takes away counts, and one nobody was asked does not", async () => {
  for (let turn = 0; turn < 5; turn++) expect(await ask(null)).toBeNull();
  for (let turn = 0; turn < 3; turn++) {
    const caller = new AbortController();
    const asked = questions.ask(SPY, caller.signal, () => new Promise<never>(() => {}));
    await Bun.sleep(0);
    caller.abort();
    expect(await asked).toBe(false);
  }
  expect(await ask("yes")).toBeNull();
});

test("one that is called off while it waits is never shown, and holds up no other", async () => {
  let answer = (_yes: boolean) => {};
  const first = questions.ask(
    SPY,
    live(),
    () => new Promise<boolean>((resolve) => (answer = resolve)),
  );
  // The first is open by the time the others wait.
  await Bun.sleep(0);
  const caller = new AbortController();
  const second = questions.ask(SPY, caller.signal, () => {
    throw new Error("It was called off");
  });
  const third = ask("yes");
  caller.abort();
  expect(await second).toBeNull();
  expect(offered).toEqual([]);
  answer(true);
  expect(await first).toBe(true);
  expect(await third).toBe("yes");
});

test("Never Allow holds, for one without a name until the user logs out", async () => {
  await ask(false);
  await ask(false);
  offered.at(-1)?.choose();
  expect(offered.at(-1)?.note).toBe("Spy can’t ask you for anything any more");
  time = 60 * 60_000;
  expect(await ask("yes")).toBeNull();
  // The user changed it in Settings.
  refused.clear();
  expect(await ask("yes")).toBe("yes");

  await ask(false, NAMELESS);
  await ask(false, NAMELESS);
  offered.at(-1)?.choose();
  expect(offered.at(-1)?.note).toContain("log out");
  time = 120 * 60_000;
  expect(await ask("yes", NAMELESS)).toBeNull();
  expect(refused.size).toBe(0);
});
