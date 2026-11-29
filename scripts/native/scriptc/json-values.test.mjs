import { expect, test } from "bun:test";
import { jsonRecord, jsonArray, jsonString, jsonStrings } from "./json-values.mjs";

test("tooling metadata admission retains the original record and opaque fields", () => {
  const functions = [{ name: "ffi", opaque: { future: [null, 4] } }];
  const value = { libraries: ["lib.a"], functions, future: { untouched: true } };
  expect(jsonRecord(value, "manifest")).toBe(value);
  expect(jsonArray(value.functions, "functions")).toBe(functions);
  expect(jsonStrings(value.libraries, "libraries")).toBe(value.libraries);
  expect(value.future).toEqual({ untouched: true });
  expect(jsonString("", "optional name")).toBe("");
  expect(jsonStrings([], "libraries")).toEqual([]);
});

test("tooling metadata admission rejects malformed consumed shapes", () => {
  for (const value of [null, false, 0, "metadata", []])
    expect(() => jsonRecord(value, "manifest")).toThrow("must be an object");
  for (const value of [null, "lib.a", 1])
    expect(() => jsonArray(value, "functions")).toThrow("must be an array");
  for (const value of [[1], [null], ["lib.a", {}]])
    expect(() => jsonStrings(value, "libraries")).toThrow("must contain strings");
  expect(() => jsonString(3, "version")).toThrow("must be a string");
});
