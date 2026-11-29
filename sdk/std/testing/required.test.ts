import { expect, test } from "bun:test";
import { required } from "./required.ts";

test("an absent fixture fails with its contextual message", () => {
  expect(() => required(null, "Expected the active window")).toThrow("Expected the active window");
  expect(() => {
    required(undefined, "Expected the selected row");
  }).toThrow("Expected the selected row");
});

test("required preserves falsy fixture values and object identity", () => {
  expect(required(false, "Expected a boolean")).toBe(false);
  expect(required(0, "Expected an index")).toBe(0);
  expect(required("", "Expected text")).toBe("");
  const row = { id: "selected" };
  expect(required(row, "Expected a row")).toBe(row);
});
