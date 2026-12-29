import { expect, test } from "bun:test";
import { errorText, YoreError } from "./errors.ts";

test("YoreError keeps message and code separate", () => {
  const error = new YoreError("No such file", "ENOENT");

  expect(error.message).toBe("No such file");
  expect(error.code).toBe("ENOENT");
  expect(String(error)).toBe("Error [ENOENT]: No such file");
});

test("a failure's text for the user is its message, with no name or code", () => {
  expect(errorText(new YoreError("No such file", "ENOENT"))).toBe("No such file");
  expect(errorText(new TypeError("Not a list"))).toBe("Not a list");
  expect(errorText("stopped")).toBe("stopped");
});
