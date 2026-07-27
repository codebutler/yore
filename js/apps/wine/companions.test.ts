import { describe, expect, test } from "bun:test";
import { DEMO_COMPANION_REMOTES, EXE_COMPANION_REMOTES } from "./companions.ts";

describe("wine companions", () => {
  test("Write installs/fetches wordpad.exe + riched20", () => {
    expect(DEMO_COMPANION_REMOTES.write?.some((p) => /wordpad\.exe$/i.test(p))).toBe(true);
    expect(DEMO_COMPANION_REMOTES.write?.some((p) => /riched20\.dll$/i.test(p))).toBe(true);
    expect(EXE_COMPANION_REMOTES["write.exe"]?.some((p) => /wordpad\.exe$/i.test(p))).toBe(true);
  });

  test("WordPad installs/fetches riched20.dll", () => {
    expect(DEMO_COMPANION_REMOTES.wordpad?.some((p) => /riched20\.dll$/i.test(p))).toBe(true);
    expect(EXE_COMPANION_REMOTES["wordpad.exe"]?.some((p) => /riched20\.dll$/i.test(p))).toBe(true);
  });
});
