import { expect, test } from "bun:test";
import { YoreError } from "../../sdk/std/errors.ts";
import { unavailable } from "./unavailable.ts";

test("a seam a standalone app lacks names the feature and the app kind", () => {
  let thrown: unknown;
  try {
    unavailable("Version history", "macos-app");
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(YoreError);
  expect((thrown as YoreError).code).toBe("ENOTSUP");
  expect((thrown as YoreError).message).toBe(
    "Version history is not available in a standalone app",
  );
});

test("a seam YoreOS lacks names YoreOS", () => {
  expect(() => unavailable("Printing", "yoreos")).toThrow("Printing is not available in YoreOS");
});
