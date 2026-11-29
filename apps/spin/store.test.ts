import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { pageNameFromPath, parsePairs, surfPathFor } from "./store.ts";

// Spin asks for its site folder by name: bind the VFS's answers.
let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

test("page names preserve empty and trailing path components", () => {
  expect(pageNameFromPath("")).toBe("");
  expect(pageNameFromPath("/folder/")).toBe("");
  expect(pageNameFromPath("/folder/page.md")).toBe("page");
  expect(surfPathFor("/other/")).toBe("/");
});

test("pair parsing retains foreign text coercion and original conversion errors", () => {
  const calls: unknown[] = [];
  const form = {
    [Symbol.toPrimitive](hint: string) {
      calls.push(this, hint);
      return "key=value&flag";
    },
  };
  expect(parsePairs(form)).toEqual({ key: "value", flag: "" });
  expect(calls).toEqual([form, "string"]);
  expect(parsePairs(null)).toEqual({});
  expect(parsePairs(42)).toEqual({ "42": "" });
  const failure = new Error("conversion failed");
  expect(() =>
    parsePairs({
      [Symbol.toPrimitive]() {
        throw failure;
      },
    }),
  ).toThrow(failure);
});
