import { describe, expect, test } from "bun:test";
import { buzzServiceRefCount, isBuzzServiceUp, resetBuzzServiceForTests } from "./service.ts";

describe("buzz service refs", () => {
  test("starts idle", () => {
    resetBuzzServiceForTests();
    expect(buzzServiceRefCount()).toBe(0);
    expect(isBuzzServiceUp()).toBe(false);
  });
});
