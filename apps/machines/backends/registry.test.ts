// registry.test.js
import { test, expect } from "bun:test";
import type { Backend } from "./backend-types.ts";
import { mockBackend } from "./mock.ts";
import { GALLERY_BACKEND_IDS } from "./registry.ts";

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
  expect(GALLERY_BACKEND_IDS).toEqual(["v86", "minivmac", "basiliskii", "qemu", "tinyemu"]);
  expect(GALLERY_BACKEND_IDS).not.toContain("mock");
});
