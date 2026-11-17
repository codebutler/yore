import { expect, test } from "bun:test";
import { Text } from "../../sdk/gui/toolkit.ts";
import { formatPropertyValue, isPropertiesEntry, titleCase } from "./properties-metadata.ts";

test("Properties formats existing scalar and JSON metadata without dropping values", () => {
  expect(titleCase("modifiedAt_custom-name")).toBe("Modified At Custom Name");
  expect(titleCase("x")).toBe("X");
  expect(formatPropertyValue(null)).toBe("");
  expect(formatPropertyValue(false)).toBe("No");
  expect(formatPropertyValue(true)).toBe("Yes");
  expect(formatPropertyValue(0)).toBe("0");
  expect(formatPropertyValue("literal")).toBe("literal");
  expect(formatPropertyValue(12n)).toBe("12");
  expect(formatPropertyValue({ alpha: [1, false] })).toBe(
    '{\n  "alpha": [\n    1,\n    false\n  ]\n}',
  );
});

test("Properties retains native coercion receiver, hint and raw failure after JSON refusal", () => {
  const hints: string[] = [];
  const value: { self: unknown; [Symbol.toPrimitive](hint: string): string } = {
    self: null,
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(value);
      hints.push(hint);
      return "cycle caption";
    },
  };
  value.self = value;
  expect(formatPropertyValue(value)).toBe("cycle caption");
  expect(hints).toEqual(["string"]);
  const plainCycle: { self?: unknown } = {};
  plainCycle.self = plainCycle;
  expect(formatPropertyValue(plainCycle)).toBe("[object Object]");
  const failure = new Error("metadata conversion failed");
  const rejected = {
    toJSON() {
      throw new Error("not JSON");
    },
    [Symbol.toPrimitive]() {
      expect(this).toBe(rejected);
      throw failure;
    },
  };
  let observed: unknown;
  try {
    formatPropertyValue(rejected);
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(failure);
});

test("Properties still rejects function and Symbol captions at Text's unsupported undefined boundary", () => {
  for (const value of [() => 1, Symbol("metadata")]) {
    const caption = formatPropertyValue(value);
    expect(caption).toBeUndefined();
    const cell = new Text();
    expect(() => {
      // The legacy caller supplies undefined; apply preserves the exact Text receiver.
      // oxlint-disable-next-line typescript/unbound-method
      Reflect.apply(cell.text, cell, [caption]);
    }).toThrow(TypeError);
    cell.dispose();
  }
});

test("Properties follow admission retains valid record and opaque xattr identities", () => {
  const metadata = { a: 1 };
  const callback = () => 1;
  const entry = {
    id: "inode",
    path: "/Home/item",
    type: "note",
    size: 12,
    year: 2026,
    modifiedAt: 100,
    originalPath: null,
    metadata,
    callback,
  };
  const raw: unknown = entry;
  expect(isPropertiesEntry(raw)).toBe(true);
  if (!isPropertiesEntry(raw)) throw new Error("valid record refused");
  expect(raw).toBe(entry);
  expect(raw.metadata).toBe(metadata);
  expect(raw.callback).toBe(callback);
  expect(isPropertiesEntry({ path: null, arbitrary: Symbol("opaque") })).toBe(true);
  for (const malformed of [
    null,
    [],
    "entry",
    { id: 1 },
    { path: {} },
    { size: "12" },
    { year: false },
  ]) {
    expect(isPropertiesEntry(malformed)).toBe(false);
  }
});
