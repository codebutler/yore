import { describe, expect, test } from "bun:test";
import { MIRROR_EXCLUDE, guestPathToRel } from "./mirror.ts";

describe("path mapping", () => {
  test("guest → rel", () => {
    expect(guestPathToRel("c:\\sub\\note.txt")).toBe("sub/note.txt");
    expect(guestPathToRel("c:\\note.txt")).toBe("note.txt");
  });

  test("system tree + exe alias are excluded", () => {
    for (const p of [
      "c:\\app.exe",
      "c:\\windows\\system.ini",
      "c:\\temp\\scratch.tmp",
      "c:\\program files\\x\\y.dat",
    ]) {
      expect(MIRROR_EXCLUDE.test(p)).toBe(true);
      expect(guestPathToRel(p)).toBeNull();
    }
    // A real save at the root or a program subdir IS kept.
    expect(guestPathToRel("c:\\note.txt")).toBe("note.txt");
    expect(guestPathToRel("c:\\saves\\game1.sav")).toBe("saves/game1.sav");
  });
});
