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
    give: (value: string) => {
      give(value);
    },
  };
}

/** Lets what was answered be heard. */
const heard = () => Bun.sleep(5);

test("the answers come in the order of the questions", async () => {
  const late = answers(times);
  const asked = [question("a", 20).it, question("b", 0).it];
  expect(await late.ask(asked)).toEqual([{ value: "a answers" }, { value: "b answers" }]);
  expect(await late.ask([])).toEqual([]);
  expect(await late.wait(asked)).toEqual(["a answers", "b answers"]);
});

test("one that never answers holds nobody up, and is asked once", async () => {
  const late = answers(times);
  const dead = question("dead");
  const began = performance.now();
  expect(await late.ask([question("near", 0).it, dead.it])).toEqual([
    { value: "near answers" },
    null,
  ]);
  expect(performance.now() - began).toBeLessThan(2000);
  // The next to ask does not wait for it at all.
  expect(await late.ask([dead.it])).toEqual([null]);
  expect(dead.asked()).toBe(1);
});

test("a late answer is told of, and given until there is another", async () => {
  const told: string[] = [];
  const late = answers({ ...times, tell: (key) => void told.push(key) });
  const slow = question("slow");
  expect(await late.ask([slow.it])).toEqual([null]);
  slow.give("one");
  await heard();
  expect(told).toEqual(["slow"]);
  // It is asked again each time. That it says the same is told to nobody:
  // whoever hears asks again, and that would go on for ever.
  for (let turn = 0; turn < 3; turn++) {
    expect(await late.ask([slow.it])).toEqual([{ value: "one" }]);
    slow.give("one");
    await heard();
  }
  expect(slow.asked()).toBe(4);
  expect(told).toEqual(["slow"]);
  expect(await late.ask([slow.it])).toEqual([{ value: "one" }]);
  slow.give("two");
  await heard();
  expect(told).toEqual(["slow", "slow"]);
  expect(await late.ask([slow.it])).toEqual([{ value: "two" }]);
});

test("an answer from before a change is not given out", async () => {
  const told: string[] = [];
  const late = answers({ ...times, tell: (key) => void told.push(key) });
  const slow = question("slow");
  await late.ask([slow.it]);
  slow.give("old");
  await heard();
  late.forget((key) => key === "slow");
  expect(await late.ask([slow.it])).toEqual([null]);
  // It changes while it owes its answer: that is told of, and not taken.
  late.forget((key) => key === "slow");
  slow.give("old");
  await heard();
  expect(told).toEqual(["slow", "slow"]);
  expect(await late.ask([slow.it])).toEqual([null]);
});

test("who needs every answer waits, and has it as things are by then", async () => {
  const late = answers(times);
  const slow = question("slow");
  await late.ask([slow.it]);
  const all = late.wait([question("near", 0).it, slow.it]);
  slow.give("before");
  await heard();
  expect(slow.asked()).toBe(2);
  slow.give("now");
  expect(await all).toEqual(["near answers", "now"]);
});

test("one that others wait for is not asked again by a view", async () => {
  const late = answers(times);
  const dead = question("dead");
  const all = late.wait([dead.it]);
  await Bun.sleep(300);
  expect(await late.ask([dead.it])).toEqual([null]);
  expect(dead.asked()).toBe(1);
  dead.give("at last");
  expect(await all).toEqual(["at last"]);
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
