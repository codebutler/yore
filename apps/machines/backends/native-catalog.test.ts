import { expect, test } from "bun:test";
import { nativeAssets, NATIVE_PROFILES, nativeProfile } from "./native-catalog.ts";
import { V86_PROFILES } from "./v86-catalog.ts";

const byId = (id: string) => NATIVE_PROFILES.find((each) => each.id === id);

test("a system is there once, and starts from one thing", () => {
  expect(new Set(NATIVE_PROFILES.map(({ id }) => id)).size).toBe(NATIVE_PROFILES.length);
  for (const { id, config } of NATIVE_PROFILES) {
    const { fda, hda, cdrom, bzimage, shipped } = config;
    const starts = [fda, hda, cdrom, bzimage, shipped].filter(Boolean);
    expect(`${id}: ${String(starts.length)}`).toBe(`${id}: 1`);
  }
});

test("what QEMU cannot read is not offered", () => {
  const missing = V86_PROFILES.filter(({ id }) => !byId(id)).map(({ id }) => id);
  // Files served one by one, and images packed for v86.
  expect(missing).toContain("archlinux-boot");
  expect(missing).toContain("serenity-boot");
  expect(missing.length).toBeLessThan(10);
});

test("each system gets the hardware it knows", () => {
  expect(byId("windows98-boot")?.config).toMatchObject({
    age: "emulated",
    card: "pcnet",
    localTime: true,
    tablet: true,
  });
  expect(byId("windowsxp")?.config).toMatchObject({ age: "old", card: "pcnet", tablet: false });
  // It started from a state of v86's; here from the disk that belongs to it.
  expect(byId("windows-me")?.config.hda?.url).toContain("windowsme");
  expect(byId("buildroot")?.config).toMatchObject({ card: "virtio" });
  expect(byId("buildroot")?.config.commandLine).toContain("tsc=reliable");
});

test("a file in parts is fetched in parts, another whole", () => {
  const whole = nativeProfile({
    id: "a",
    name: "A",
    description: "",
    icon: "px-monitor",
    config: { fda: { url: "//example.org/a.img", size: 10 } },
  });
  expect(whole && nativeAssets(whole.config)).toEqual([
    { url: "https://example.org/a.img", size: 10, chunkSize: 10, whole: true, name: "a.img" },
  ]);
  const parts = nativeProfile({
    id: "b",
    name: "B",
    description: "",
    icon: "px-monitor",
    config: {
      hda: { url: "https://example.org/b/.img", size: 10, use_parts: true, fixed_chunk_size: 4 },
    },
  });
  expect(parts && nativeAssets(parts.config)).toEqual([
    { url: "https://example.org/b/.img", size: 10, chunkSize: 4, name: "B" },
  ]);
});
