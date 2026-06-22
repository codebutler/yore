// @ts-nocheck
import { test, expect } from "bun:test";
import { MINIVMAC_PROFILES } from "./minivmac-catalog.js";

test("profiles have unique ids and required fields", () => {
  const ids = MINIVMAC_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const p of MINIVMAC_PROFILES) {
    expect(p.name).toBeTruthy();
    expect(p.icon).toMatch(/^px-/);
    expect(p.config.rom).toContain("vendor/minivmac/");
    expect(p.config.disk).toContain("vendor/minivmac/");
  }
});
