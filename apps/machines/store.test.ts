import { test, expect } from "bun:test";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import {
  dedupeName,
  isVmRecord,
  makeVmRecord,
  mergeVmConfig,
  normalizeOverrides,
  vmDir,
  vmJsonPath,
  vmSnapshotPath,
  vmDiskPath,
  vmNvramPath,
  vmsDir,
} from "./store.ts";

test("dedupeName returns base when free", () => {
  expect(dedupeName("FreeDOS", [])).toBe("FreeDOS");
});

test("dedupeName appends the first free counter", () => {
  expect(dedupeName("FreeDOS", ["FreeDOS"])).toBe("FreeDOS 2");
  expect(dedupeName("FreeDOS", ["FreeDOS", "FreeDOS 2"])).toBe("FreeDOS 3");
});

test("mergeVmConfig overlays overrides without touching other keys", () => {
  const config = { memory_size: 128, vga_memory_size: 8, hda: { url: "x" } };
  expect(mergeVmConfig(config, { memory_size: 512 })).toEqual({
    memory_size: 512,
    vga_memory_size: 8,
    hda: { url: "x" },
  });
});

test("mergeVmConfig returns config as-is with no overrides", () => {
  const config = { memory_size: 128 };
  expect(mergeVmConfig(config)).toBe(config);
  expect(mergeVmConfig(config, null)).toBe(config);
  expect(mergeVmConfig(config, {})).toBe(config);
});

test("normalizeOverrides drops values equal to the profile default", () => {
  const defaults = { memory_size: 128, vga_memory_size: 8 };
  expect(normalizeOverrides({ memory_size: 512, vga_memory_size: 8 }, defaults)).toEqual({
    memory_size: 512,
  });
});

test("normalizeOverrides returns null when everything is stock", () => {
  const defaults = { memory_size: 128, vga_memory_size: 8 };
  expect(normalizeOverrides({ memory_size: 128, vga_memory_size: 8 }, defaults)).toBeNull();
  expect(normalizeOverrides({}, defaults)).toBeNull();
});

test("normalizeOverrides skips undefined values", () => {
  expect(normalizeOverrides({ memory_size: undefined }, { memory_size: 128 })).toBeNull();
});

test("normalizeOverrides handles boolean + enum values like any other kind", () => {
  const defaults = { acpi: false, boot_order: 0x312 };
  // Toggling acpi on and repointing boot order are both non-default → kept.
  expect(normalizeOverrides({ acpi: true, boot_order: 0x123 }, defaults)).toEqual({
    acpi: true,
    boot_order: 0x123,
  });
  // Back to the declared defaults (acpi off, stock boot order) → nothing stored.
  expect(normalizeOverrides({ acpi: false, boot_order: 0x312 }, defaults)).toBeNull();
});

test("mergeVmConfig overlays boolean + enum overrides", () => {
  const config = { memory_size: 128, acpi: false };
  expect(mergeVmConfig(config, { acpi: true, boot_order: 0x123 })).toEqual({
    memory_size: 128,
    acpi: true,
    boot_order: 0x123,
  });
});

test("makeVmRecord builds a full record", () => {
  const rec = makeVmRecord(
    { name: "FreeDOS", backendId: "v86", profileId: "freedos" },
    1000,
    () => "fixed-id",
  );
  expect(rec).toEqual({
    id: "fixed-id",
    name: "FreeDOS",
    backendId: "v86",
    profileId: "freedos",
    createdAt: 1000,
    lastBootedAt: null,
  });
});

test("vm paths nest under Machines' data folder", () => {
  const release = bindFileSystem({
    appDataFolder: (id: string) => `/Home/Library/${id}`,
    invalidate() {},
  } as unknown as FileSystemHost);
  try {
    expect(vmsDir()).toBe("/Home/Library/machines/vms");
    expect(vmDir("abc")).toBe("/Home/Library/machines/vms/abc");
    expect(vmJsonPath("abc")).toBe("/Home/Library/machines/vms/abc/vm.json");
    expect(vmSnapshotPath("abc")).toBe("/Home/Library/machines/vms/abc/snapshot");
    expect(vmDiskPath("abc")).toBe("/Home/Library/machines/vms/abc/disks/hda");
    expect(vmNvramPath("abc")).toBe("/Home/Library/machines/vms/abc/nvram");
  } finally {
    release();
  }
});

test("isVmRecord accepts a full record and rejects junk", () => {
  expect(
    isVmRecord({
      id: "x",
      name: "N",
      backendId: "v86",
      profileId: "freedos",
      createdAt: 1,
      lastBootedAt: null,
    }),
  ).toBe(true);
  expect(isVmRecord({ id: "x", name: "N" })).toBe(false);
  expect(isVmRecord(null)).toBe(false);
});
