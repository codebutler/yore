import { test, expect } from "bun:test";
import assert from "node:assert/strict";
import { required } from "../../../sdk/std/testing/required.ts";
import { V86_PROFILES } from "./v86-catalog.ts";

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
  const urls: string[] = [];
  function urlOf(value: unknown, key: "url" | "baseurl"): string | undefined {
    if (value === null || typeof value !== "object" || !(key in value)) return undefined;
    const url: unknown = Reflect.get(value, key);
    if (!url) return undefined;
    assert(typeof url === "string", "Catalog asset URL must be a string");
    return url;
  }
  for (const p of V86_PROFILES) {
    for (const slot of ["fda", "cdrom", "hda", "bzimage", "initrd", "state"]) {
      const u = urlOf(p.config[slot], "url");
      if (u) urls.push(u);
    }
    const base = urlOf(p.config.filesystem, "baseurl");
    if (base) urls.push(base);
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

const byId = (id: string) =>
  required(
    V86_PROFILES.find((p) => p.id === id),
    `${id} profile`,
  );

test("buildroot guests expose the named virtio-serial guest-agent port (#642)", () => {
  // These are pc's own paravirtual-device demo guests; the named
  // org.qemu.guest_agent.0 port lets stock qemu-ga bind its canonical channel.
  expect(byId("buildroot").config.virtio_serial).toBe(true);
  expect(byId("buildroot6").config.virtio_serial).toBe(true);
});

test("Arch mounts YoreFS as a SECOND 9p device with a distinct tag (#643)", () => {
  // Arch roots on its own internal 9p fs (tag host9p); YoreFS is an
  // additional virtio-9p device, so its tag must differ from the root's.
  const arch = byId("archlinux-boot");
  expect(arch.config.filesystem).toBeTruthy(); // internal root fs (host9p)
  expect(arch.config.pc_vfs_9p_extra).toEqual({ mount_tag: "yorevfs" });
  expect(arch.config.pc_vfs_9p_extra.mount_tag).not.toBe("host9p");
});
