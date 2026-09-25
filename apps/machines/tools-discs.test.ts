import { test, expect } from "bun:test";
import { TOOLS_DISCS } from "./tools-discs.ts";
import { getPackage } from "../../../sdk/system/packages/internal/registry.ts";

test("every tools disc resolves to a real disc (iso) package", () => {
  expect(TOOLS_DISCS.length).toBeGreaterThan(0);
  for (const d of TOOLS_DISCS) {
    const entry = getPackage(d.pkgId); // throws on an unknown/typo'd id
    // A tools disc is a mountable .iso, never a "files"-kind package.
    expect(entry.kind).toBeUndefined();
    expect(entry.isoName).toMatch(/\.iso$/);
    expect(d.label.length).toBeGreaterThan(0);
  }
});

test("tools disc ids and labels are unique", () => {
  const ids = TOOLS_DISCS.map((d) => d.pkgId);
  const labels = TOOLS_DISCS.map((d) => d.label);
  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set(labels).size).toBe(labels.length);
});

test("the expected upstream tools discs are offered", () => {
  const ids = TOOLS_DISCS.map((d) => d.pkgId).sort();
  expect(ids).toEqual(["spice-guest-tools", "virtio-win", "vmware-tools"]);
});
