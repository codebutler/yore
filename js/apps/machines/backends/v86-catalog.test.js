// @ts-nocheck
import { test, expect } from "bun:test";
import { V86_PROFILES } from "./v86-catalog.js";

test("the catalog is large (full v86 gallery)", () => {
  expect(V86_PROFILES.length).toBeGreaterThan(100);
});

test("every profile has the required Profile fields", () => {
  for (const p of V86_PROFILES) {
    expect(typeof p.id).toBe("string");
    expect(p.id.length).toBeGreaterThan(0);
    expect(typeof p.name).toBe("string");
    expect(typeof p.description).toBe("string");
    expect(p.icon).toMatch(/^px-/);
    expect(typeof p.config).toBe("object");
    expect(typeof p.config.memory_size).toBe("number");
  }
});

test("every profile is bootable (has an image/kernel/filesystem source)", () => {
  for (const p of V86_PROFILES) {
    const c = p.config;
    const bootable =
      c.fda || c.cdrom || c.hda || c.bzimage || c.multiboot || c.filesystem || c.state;
    expect(bootable).toBeTruthy();
  }
});

test("all remote image URLs point at the CORS-safe i.copy.sh CDN", () => {
  const urls = [];
  for (const p of V86_PROFILES) {
    for (const slot of ["fda", "cdrom", "hda", "bzimage", "initrd", "state"]) {
      const u = p.config[slot]?.url;
      if (u) urls.push(u);
    }
    if (p.config.filesystem?.baseurl) urls.push(p.config.filesystem.baseurl);
  }
  expect(urls.length).toBeGreaterThan(50);
  // Every URL is absolute (https or protocol-relative); the vast majority are
  // the CORS-safe v86 CDN i.copy.sh (a couple of guests link their own host).
  for (const u of urls) expect(u).toMatch(/^(https:)?\/\//);
  const icopy = urls.filter((u) => u.includes("i.copy.sh"));
  expect(icopy.length).toBeGreaterThan(100);
});

test("profile ids are unique", () => {
  const ids = V86_PROFILES.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
});
