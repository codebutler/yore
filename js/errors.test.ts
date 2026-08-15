import { expect, test } from "bun:test";
import { YoreError } from "./errors.ts";

test("YoreError keeps message and code separate", () => {
  const error = new YoreError("No such file", "ENOENT");

  expect(error.message).toBe("No such file");
  expect(error.code).toBe("ENOENT");
  expect(String(error)).toBe("Error [ENOENT]: No such file");
});
