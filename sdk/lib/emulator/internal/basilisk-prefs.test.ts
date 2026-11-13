// @ts-nocheck
import { test, expect } from "bun:test";
import { buildBasiliskPrefs } from "./basilisk-prefs.ts";

test("default prefs include rom, disk, screen, ramsize, idlewait, audio+cdrom on", () => {
  const p = buildBasiliskPrefs();
  expect(p).toContain("rom /rom\n");
  expect(p).toContain("disk /disk0\n");
  expect(p).toContain("cdrom /cdrom0\n");
  expect(p).toContain("screen win/640/480\n");
  expect(p).toContain("ramsize 16777216\n");
  expect(p).toContain("idlewait true\n");
  expect(p).toContain("nocdrom false\n");
  expect(p).toContain("nosound false\n");
  expect(p).toContain("ether js\n");
  expect(p).toContain("extfs /Shared/\n");
});

test("custom screen and ramsize; can mute and disable cdrom", () => {
  const p = buildBasiliskPrefs({
    screenW: 800,
    screenH: 600,
    ramsize: 32 << 20,
    nosound: true,
    nocdrom: true,
  });
  expect(p).toContain("screen win/800/600\n");
  expect(p).toContain("ramsize 33554432\n");
  expect(p).toContain("nosound true\n");
  expect(p).toContain("nocdrom true\n");
  expect(p).not.toContain("cdrom /cdrom0\n");
});

test("extra disks are declared write-protected; the boot disk is not", () => {
  const p = buildBasiliskPrefs({ extraDisks: ["/Infinite HD"] });
  expect(p).toContain("disk /disk0\n");
  // `*` is Basilisk's read-only marker (disk.cpp DiskInit): the guest sees a
  // locked volume instead of one whose every write fails.
  expect(p).toContain("disk */Infinite HD\n");
  expect(p).not.toContain("disk /Infinite HD\n");
});
