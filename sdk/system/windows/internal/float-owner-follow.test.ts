import { describe, expect, test } from "bun:test";
import { floatOwnerFollow } from "./float-owner-follow.ts";

describe("floatOwnerFollow", () => {
  test("a restored float's first show hands focus back to the owner", () => {
    expect(floatOwnerFollow(true, false, false)).toBe("show-and-restore-owner");
  });

  test("a float the user just asked for keeps the focus its first show took", () => {
    expect(floatOwnerFollow(true, false, true)).toBe("show");
  });

  test("coming back with the owner raises the float and then the owner", () => {
    expect(floatOwnerFollow(false, false, true)).toBe("show-and-restore-owner");
    expect(floatOwnerFollow(false, false, false)).toBe("show-and-restore-owner");
  });

  test("the first read while the owner is already away does not hide a window that starts minimized", () => {
    expect(floatOwnerFollow(true, true, false)).toBe("idle");
    expect(floatOwnerFollow(true, true, true)).toBe("idle");
  });

  test("a later read hides the float while the owner is away", () => {
    expect(floatOwnerFollow(false, true, true)).toBe("hide");
  });
});
