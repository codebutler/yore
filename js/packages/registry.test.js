import { test, expect } from "bun:test";
import { getPackage, listPackages } from "./registry.js";

test("getPackage returns the sample entry with all required fields", () => {
  const e = getPackage("sample");
  expect(e.pkgId).toBe("sample");
  for (const k of ["title", "isoName", "url", "bytes", "sha256", "version", "volumeName"]) {
    expect(e[k] !== undefined && e[k] !== null && e[k] !== "").toBe(true);
  }
  expect(e.isoName).toMatch(/\.iso$/);
});

test("getPackage throws on unknown id", () => {
  expect(() => getPackage("nope")).toThrow();
});

test("all package ids are unique", () => {
  const ids = listPackages().map((p) => p.pkgId);
  expect(new Set(ids).size).toBe(ids.length);
});
