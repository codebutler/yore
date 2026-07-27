import { describe, expect, test } from "bun:test";
import { boxedDriveMap, boxedOverlayRoot } from "./mounts.ts";

describe("boxed mounts", () => {
  test("overlay root sanitizes instance key", () => {
    expect(boxedOverlayRoot("boxed:ski32")).toBe("/Home/Library/Wine/Boxed/boxed:ski32");
    expect(boxedOverlayRoot("a/b")).toBe("/Home/Library/Wine/Boxed/a_b");
  });

  test("drive map defaults Z: to /Home", () => {
    const m = boxedDriveMap({ instanceKey: "x", exeDirHost: "/Home/Games/foo" });
    expect(m.zDriveHost).toBe("/Home");
    expect(m.cDriveHost).toBe("/Home/Games/foo");
    expect(m.overlayHost).toContain("/Home/Library/Wine/Boxed/");
  });
});
