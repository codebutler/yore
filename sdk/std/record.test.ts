import { expect, test } from "bun:test";
import { propertyAt } from "./record.ts";

test("dictionary probes retain missing, falsy and inherited property behavior", () => {
  const values: Record<string, number> = { zero: 0 };
  Object.setPrototypeOf(values, { inherited: 42 });
  expect(propertyAt(values, "missing")).toBeUndefined();
  expect(propertyAt(values, "zero")).toBe(0);
  expect(propertyAt(values, "inherited")).toBe(42);
});

test("dictionary getters run once on the original receiver and retain failures", () => {
  let reads = 0;
  const failure = new Error("dictionary getter failed");
  const values: Record<string, number> = {
    get current() {
      expect(this).toBe(values);
      reads++;
      return 7;
    },
    get failed(): number {
      throw failure;
    },
  };
  expect(propertyAt(values, "current")).toBe(7);
  expect(reads).toBe(1);
  expect(() => propertyAt(values, "failed")).toThrow(failure);
});
