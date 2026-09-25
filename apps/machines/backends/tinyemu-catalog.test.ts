// @ts-nocheck
import { test, expect } from "bun:test";
import { TINYEMU_PROFILES } from "./tinyemu-catalog.ts";

test("profiles have unique ids and required fields", () => {
  const ids = TINYEMU_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBeGreaterThan(0);
  for (const p of TINYEMU_PROFILES) {
    expect(p.name).toBeTruthy();
    expect(p.description).toBeTruthy();
    expect(p.icon).toMatch(/^px-/);
    // backend-private config the tinyemu backend reads at boot
    expect(typeof p.config.ramMB).toBe("number");
    expect(p.config.ramMB).toBeGreaterThan(0);
    expect(typeof p.config.cmdline).toBe("string");
    expect(p.config.cmdline).toContain("console=hvc0");
  }
});

test("the riscv64 profile enables the native pc-VFS virtio-9p device (#658)", () => {
  const p = TINYEMU_PROFILES.find((p) => p.id === "tinyemu-linux-riscv64");
  expect(p?.config.pcVfs9p).toBe(true);
  // networking stays on too — DHCP lease + internet egress; the 9p mount no
  // longer depends on it.
  expect(p?.config.net).toBe(true);
});
