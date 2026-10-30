import { expect, test } from "bun:test";
import { createEnteredForms } from "./current-form.ts";

test("the innermost running block owns nested Load and its calls", () => {
  const entered = createEnteredForms();
  const owners = new Map([
    [1, "outer"],
    [2, "timer"],
  ]);
  const current = (running: number[]) => entered.current(running, (id) => owners.get(id) ?? null);
  expect(current([1])).toBe("outer");
  entered.enter("loaded", 1);
  expect(current([1])).toBe("loaded");
  expect(current([1, 2])).toBe("timer");
  entered.enter("inner", 2);
  expect(current([1, 2])).toBe("inner");
  entered.leave("inner");
  expect(current([1, 2])).toBe("timer");
  entered.leave("loaded");
  expect(current([1])).toBe("outer");
});

test("aborted Load entries and runtime interprets do not outlive their turn", () => {
  const entered = createEnteredForms();
  entered.enter("failed", 3);
  expect(entered.current([3], () => null)).toBe("failed");
  expect(entered.current([4], () => "next")).toBe("next");
  entered.enter("startup", null);
  expect(entered.current([], () => null)).toBe("startup");
  entered.interpretSettled();
  expect(entered.current([], () => null)).toBeNull();
});
