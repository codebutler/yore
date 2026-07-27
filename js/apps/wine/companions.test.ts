import { describe, expect, test } from "bun:test";
import { DEMO_COMPANION_REMOTES, EXE_COMPANION_REMOTES } from "./companions.ts";

describe("wine companions", () => {
  test("Write installs/fetches wordpad.exe", () => {
    expect(DEMO_COMPANION_REMOTES.write?.some((p) => /wordpad\.exe$/i.test(p))).toBe(true);
    expect(EXE_COMPANION_REMOTES["write.exe"]?.some((p) => /wordpad\.exe$/i.test(p))).toBe(true);
  });
});
