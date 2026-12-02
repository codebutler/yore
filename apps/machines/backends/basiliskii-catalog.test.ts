import { test, expect } from "bun:test";
import { BASILISKII_PROFILES } from "./basiliskii-catalog.ts";

test("profiles have unique ids and required fields", () => {
  const ids = BASILISKII_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const p of BASILISKII_PROFILES) {
    expect(p.name).toBeTruthy();
    expect(p.icon).toMatch(/^px-/);
    expect(p.config.rom).toContain("vendor/basiliskii/");
    expect(p.config.diskPackage).toBe("system75");
    expect(p.config.disk).toBe("System-7.5.HD.dsk.gz");
    expect(p.config.infiniteHd).toContain("vendor/basiliskii/");
    expect(p.config.ramsize).toBeGreaterThan(0);
    expect(p.config.screen).toEqual([640, 480]);
  }
});
