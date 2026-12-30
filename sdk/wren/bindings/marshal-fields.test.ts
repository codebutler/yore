import { expect, test } from "bun:test";
import { compact, valueFields } from "./marshal.ts";

test("wire value snapshots copy own data and getter values without carrying a prototype", () => {
  const tag = Symbol("metadata");
  let reads = 0;
  class NativeValue {
    readonly label = "value";
    readonly [tag] = 7;
    method(): string {
      return this.label;
    }
  }
  const value = new NativeValue();
  Object.defineProperty(value, "size", {
    enumerable: true,
    get() {
      reads++;
      return 42;
    },
  });
  Object.defineProperty(value, "hidden", { value: "internal", enumerable: false });
  const snapshot = valueFields(value);
  expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype);
  expect(snapshot.label).toBe("value");
  expect(snapshot.size).toBe(42);
  expect(reads).toBe(1);
  expect(Reflect.get(snapshot, tag)).toBe(7);
  expect("method" in snapshot).toBe(false);
  expect("hidden" in snapshot).toBe(false);
});

test("compact drops null fields, and an omitted record stays omitted", () => {
  expect(compact({ hash: "a", alt: null })).toEqual({ hash: "a" });
  expect(compact(null)).toBeUndefined();
  expect(compact(undefined)).toBeUndefined();
});
