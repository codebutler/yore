import { expect, test } from "bun:test";
import { createTurnMeter } from "./turn-meter.ts";

test("a long turn says what it was spent on, a short one nothing", () => {
  let at = 0;
  const lines: string[] = [];
  const meter = createTurnMeter({ over: 50, now: () => at, log: (line) => lines.push(line) });
  const turn = (due: number | undefined, ...spent: [string, number][]) => {
    meter.begin(due);
    for (const [part, ms] of spent) {
      at += ms;
      meter.mark(part);
    }
    meter.end();
  };
  turn(0, ["programs", 10], ["drawing", 20]);
  expect(lines).toEqual([]);
  turn(30, ["programs", 12], ["keys", 0.4], ["drawing", 200], ["programs", 3]);
  expect(lines).toEqual(["[turn] 215 ms (programs 15, drawing 200)"]);
  // It was the processor's other work that kept it waiting.
  at += 300;
  turn(at - 300, ["drawing", 5]);
  expect(lines[1]).toBe("[turn] 5 ms (drawing 5), begun 300 late");
});
