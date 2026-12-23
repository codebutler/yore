// registry.test.js
import { test, expect } from "bun:test";
import type { Backend } from "./backend-types.ts";
import { mockBackend } from "./mock.ts";
import { backendLabel, galleryBackendIds } from "./registry.ts";

function assertBackendShape(b: Backend) {
  expect(typeof b.id).toBe("string");
  expect(typeof b.label).toBe("string");
  expect(typeof b.exclusive).toBe("boolean");
  expect(typeof b.catalog).toBe("function");
  expect(typeof b.boot).toBe("function");
  for (const p of b.catalog()) {
    expect(typeof p.id).toBe("string");
    expect(typeof p.name).toBe("string");
    expect(typeof p.description).toBe("string");
    expect(p.icon).toMatch(/^px-/);
  }
}

test("mock backend conforms to the Backend interface", () => {
  assertBackendShape(mockBackend);
});

test("production gallery lists v86 + minivmac + basiliskii + qemu + tinyemu and excludes the mock backend", () => {
  const ids = galleryBackendIds(false);
  expect(ids).toEqual(["v86", "minivmac", "basiliskii", "qemu", "tinyemu"]);
  expect(ids).not.toContain("mock");
});

test("where the computer runs machines itself, only the Macs keep an emulator", () => {
  expect(galleryBackendIds(true)).toEqual(["qemu", "minivmac", "basiliskii"]);
  // A machine made for one of the others says what runs it now.
  expect(backendLabel("v86", true)).toBe("QEMU");
  expect(backendLabel("minivmac", true)).toBe("Mini vMac (68k Mac)");
  expect(backendLabel("v86", false)).toBe("v86 (x86 PC)");
});
