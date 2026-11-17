import { expect, test } from "bun:test";
import { itemAt, requiredItem } from "./array.ts";

test("optional index reads preserve bracket behavior instead of wrapping", () => {
  const values = ["first", "last"];
  expect(itemAt(values, 0)).toBe("first");
  expect(itemAt(values, 1)).toBe("last");
  expect(itemAt(values, -1)).toBeUndefined();
  expect(itemAt(values, 2)).toBeUndefined();
  const sparse: string[] = [];
  sparse.length = 3;
  expect(1 in sparse).toBe(false);
  expect(itemAt(sparse, 1)).toBeUndefined();
  expect(itemAt(new Uint8Array([3]), 1)).toBeUndefined();
  expect(itemAt("text", -1)).toBeUndefined();
});

test("index reads evaluate only the requested property and preserve failures", () => {
  let reads = 0;
  const failure = new Error("index read failed");
  const values = {
    length: 1,
    get 0(): string {
      reads++;
      return "value";
    },
    get 1(): string {
      throw failure;
    },
  };
  expect(itemAt(values, 0)).toBe("value");
  expect(reads).toBe(1);
  expect(() => itemAt(values, 1)).toThrow(failure);
});

test("requiredItem checks presence while preserving explicit undefined values", () => {
  const values = ["first", undefined, "third"];
  expect(requiredItem(values, 1)).toBeUndefined();
  expect(() => requiredItem(values, 4)).toThrow("index 4");
  expect(() => requiredItem(values, -1)).toThrow("index -1");
  expect(() => requiredItem(values, 1.5)).toThrow("index 1.5");
  const sparse: string[] = [];
  sparse.length = 1;
  expect(() => requiredItem(sparse, 0)).toThrow("index 0");
});
