import { expect, test } from "bun:test";
import { decodePortableValue, encodePortableValue } from "./portable-value-codec.ts";

const roundtrip = (value: unknown) => decodePortableValue(encodePortableValue(value));

test("preserves identity bytes, byte views and nested undefined without aliases", () => {
  const source = new Uint8Array(40).fill(7);
  const value = {
    nostrPrivKey: source.subarray(4, 36),
    prefs: { nested: { absent: undefined, bytes: new Uint8Array([0, 255]), text: "雪\u0000" } },
  };
  const encoded = encodePortableValue(value);
  source.fill(9);
  const first = decodePortableValue(encoded);
  const second = decodePortableValue(encoded);
  expect(first).toEqual({
    nostrPrivKey: new Uint8Array(32).fill(7),
    prefs: { nested: { absent: undefined, bytes: new Uint8Array([0, 255]), text: "雪\u0000" } },
  });
  expect(second).toEqual(first);
  expect(second).not.toBe(first);
});

test("preserves scalars, special numbers, dense arrays and tag-shaped user data", () => {
  for (const value of [
    undefined,
    null,
    false,
    true,
    "",
    "\ud800",
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    42,
  ])
    expect(Object.is(roundtrip(value), value)).toBe(true);
  expect(roundtrip([undefined, null, ["bytes", [1, 2]], { tag: "record" }])).toEqual([
    undefined,
    null,
    ["bytes", [1, 2]],
    { tag: "record" },
  ]);
});

test("decodes own __proto__ keys without changing prototypes", () => {
  const value: unknown = JSON.parse('{"__proto__":{"polluted":true},"constructor":"own"}');
  const result = roundtrip(value);
  expect(result).toEqual(value);
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  expect(Object.hasOwn(result, "__proto__")).toBe(true);
  expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  const dictionary = Object.create(null) as Record<string, unknown>;
  dictionary.value = undefined;
  expect(Object.getPrototypeOf(roundtrip(dictionary))).toBe(null);
});

test("rejects unsupported graphs and values rather than silently losing them", () => {
  const shared = {};
  const sparse: unknown[] = [];
  sparse.length = 2;
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  let getterCalls = 0;
  const accessor = {
    get value() {
      getterCalls++;
      return 1;
    },
  };
  const symbols = { [Symbol("key")]: 1 };
  for (const value of [
    1n,
    Symbol("value"),
    () => 1,
    new Date(),
    new Map(),
    new Set(),
    cyclic,
    [shared, shared],
    sparse,
    accessor,
    symbols,
    Object.defineProperty({}, "hidden", { value: 1 }),
    Object.defineProperty([], "extra", { value: 1 }),
    Object.assign(new Uint8Array([1]), { extra: 2 }),
  ])
    expect(() => encodePortableValue(value)).toThrow("Portable native value:");
  expect(getterCalls).toBe(0);
});

test("rejects malformed payloads and unknown versions", () => {
  const encoded = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  for (const value of [
    [],
    ["old", ["null"]],
    ["yore-native-value-v1", ["bytes", [256]]],
    [
      "yore-native-value-v1",
      [
        "record",
        [
          ["x", ["null"]],
          ["x", ["null"]],
        ],
      ],
    ],
    ["yore-native-value-v1", ["unknown", null]],
    ["yore-native-value-v1", ["string", false]],
  ])
    expect(() => decodePortableValue(encoded(value))).toThrow();
  expect(() => decodePortableValue(new Uint8Array([255]))).toThrow();
});
