// @ts-nocheck
// v86-catalog.test.js
import { test, expect } from "bun:test";
import { V86_PROFILES } from "./v86-catalog.js";

test("every profile has the required Profile fields", () => {
  for (const p of V86_PROFILES) {
    expect(typeof p.id).toBe("string");
    expect(p.id.length).toBeGreaterThan(0);
    expect(typeof p.name).toBe("string");
    expect(typeof p.description).toBe("string");
    expect(p.icon).toMatch(/^px-/);
    expect(["fda", "cdrom", "hda"]).toContain(p.config.image.kind);
    expect(p.config.image.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
  }
});

test("profile ids are unique", () => {
  const ids = V86_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
});
