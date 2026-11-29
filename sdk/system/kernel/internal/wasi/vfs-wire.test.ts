import { expect, test } from "bun:test";
import { decodeVfsList, decodeVfsStat } from "./vfs-wire.ts";
import { workerFaultText } from "./worker-protocol.ts";
const wire = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("filesystem replies retain empty files, absent entries, timestamps and extra metadata", () => {
  const file = { type: "file", size: 0, modifiedAt: 0, extension: "retained" };
  expect(decodeVfsStat(wire(file))).toEqual(file);
  expect(decodeVfsStat(wire(null))).toBeNull();
  const entries = [
    { type: "dir", name: "", extension: 3 },
    { type: "file", name: "a" },
  ];
  expect(decodeVfsList(wire(entries))).toEqual(entries);
  expect(decodeVfsList(wire([]))).toEqual([]);
});

test("filesystem replies reject malformed consumed fields", () => {
  for (const value of [
    false,
    {},
    { type: "socket", size: 1 },
    { type: "file", size: "1" },
    { type: "dir", size: 0, modifiedAt: null },
  ])
    expect(() => decodeVfsStat(wire(value))).toThrow(TypeError);
  for (const value of [null, {}, [null], [{ type: "file" }], [{ type: "file", name: 3 }]])
    expect(() => decodeVfsList(wire(value))).toThrow(TypeError);
});

test("worker diagnostics retain foreign error detail and coercion order", () => {
  expect(workerFaultText({ stack: "trace", message: "message" })).toBe("trace");
  expect(workerFaultText({ stack: null, message: 0 })).toBe("0");
  expect(workerFaultText(undefined)).toBe("undefined");
  expect(workerFaultText({ toString: () => "foreign" })).toBe("foreign");
  expect(workerFaultText({ message: { toString: () => "nested" } })).toBe("nested");
});
