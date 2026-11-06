/* oxlint-disable unicorn/no-thenable -- These objects deliberately exercise thenable adoption. */
import { expect, test } from "bun:test";
import { mapHostResult } from "./host-result.ts";

const text = (value: unknown) => String(value);

test("host thenables capture then once, call it later, and preserve its receiver", async () => {
  let reads = 0;
  let called = false;
  const value = {
    label: "answer",
    get then() {
      if (++reads > 1) throw new Error("second read");
      return function (this: { label: string }, resolve: (value: string) => void) {
        called = true;
        resolve(this.label);
      };
    },
  };
  const result = mapHostResult(value, text);
  expect(reads).toBe(1);
  expect(called).toBe(false);
  expect(await result).toBe("answer");
  expect(reads).toBe(1);
});

test("host thenables adopt nested promises and thenables, with the first settlement winning", async () => {
  const value = {
    then(resolve: (value: unknown) => void, reject: (error: unknown) => void) {
      resolve({
        then(inner: (value: unknown) => void) {
          inner(Promise.resolve("first"));
        },
      });
      reject(new Error("second"));
      resolve("third");
    },
  };
  expect(await mapHostResult(value, text)).toBe("first");
});

test("then getter and call errors are catchable, and mapping a rejection stays rejected", async () => {
  expect(() =>
    mapHostResult(
      {
        get then() {
          throw new Error("getter");
        },
      },
      text,
    ),
  ).toThrow("getter");
  await expect(
    mapHostResult(
      {
        then() {
          throw new Error("call");
        },
      },
      text,
    ),
  ).rejects.toThrow("call");
  await expect(mapHostResult(Promise.reject(new Error("promise")), text)).rejects.toThrow(
    "promise",
  );
});
