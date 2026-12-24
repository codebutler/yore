import { expect, test } from "bun:test";
import { homeDatabaseError } from "./home-database.ts";

test("a Home that a newer Yore has used is said to be that, and to be untouched", () => {
  const refused = new DOMException(
    "The requested version (5) is less than the existing version (6).",
    "VersionError",
  );
  const said = homeDatabaseError(refused);
  expect(said.message).toContain("a newer Yore");
  expect(said.message).toContain("safe and untouched");
  expect(said.cause).toBe(refused);
});

test("any other error stays what it is", () => {
  const full = new DOMException("no room", "QuotaExceededError");
  expect(homeDatabaseError(full)).toBe(full);
  expect(homeDatabaseError(null).message).toBe("IndexedDB open failed");
});
