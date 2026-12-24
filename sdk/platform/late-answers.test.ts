import { expect, test } from "bun:test";
import { createLateAnswers, type Question } from "./late-answers.ts";

const answers = createLateAnswers<string>;
const times = { quiet: 50, first: 150 };

/** Questions that answer by themselves after `ms`, or when `give` says so. */
function question(key: string, ms?: number) {
  let asked = 0;
  let give: (value: string) => void = () => {};
  const it: Question<string> = {
    key,
    ask() {
      asked++;
      return new Promise((resolve) => {
        give = resolve;
        if (ms !== undefined) setTimeout(resolve, ms, `${key} answers`);
      });
    },
  };
  return {
    it,
    asked: () => asked,
    give: () => {
      give(`${key} at last`);
    },
  };
}

test("the answers come in the order of the questions", async () => {
  const late = answers(times);
  const asked = [question("a", 20).it, question("b", 0).it];
  expect(await late.ask(asked)).toEqual([{ value: "a answers" }, { value: "b answers" }]);
  expect(await late.ask([])).toEqual([]);
});

test("one that never answers holds nobody up, and is asked once", async () => {
  const late = answers(times);
  const dead = question("dead");
  const began = performance.now();
  const [near, far] = await late.ask([question("near", 0).it, dead.it]);
  expect(near).toEqual({ value: "near answers" });
  expect(far).toHaveProperty("late");
  expect(performance.now() - began).toBeLessThan(2000);
  // The next to ask does not wait for it at all.
  const again = await late.ask([dead.it]);
  expect(again[0]).toHaveProperty("late");
  expect(dead.asked()).toBe(1);
});

test("a late answer is there for who asks again once it came", async () => {
  const late = answers(times);
  const slow = question("slow");
  const [first] = await late.ask([slow.it]);
  if (!first || !("late" in first)) throw new Error("it was not late");
  slow.give();
  await first.late;
  // Everyone who was told has it.
  expect(await late.ask([slow.it])).toEqual([{ value: "slow at last" }]);
  expect(await late.ask([slow.it])).toEqual([{ value: "slow at last" }]);
  expect(slow.asked()).toBe(1);
});

test("answers that keep coming are waited for, however long all of them take", async () => {
  const late = answers(times);
  const many = [30, 60, 90, 120, 150, 180].map((ms) => question(String(ms), ms).it);
  expect(await late.ask(many)).toEqual(many.map(({ key }) => ({ value: `${key} answers` })));
});

test("where nothing has answered yet, it is waited for longer", async () => {
  const late = answers({ quiet: 10, first: 1000 });
  expect(await late.ask([question("disk", 100).it])).toEqual([{ value: "disk answers" }]);
});
