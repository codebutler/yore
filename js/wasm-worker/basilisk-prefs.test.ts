// @ts-nocheck
import { test, expect } from "bun:test";
import { buildBasiliskPrefs } from "./basilisk-prefs.ts";

test("default prefs include rom, disk, screen, ramsize, idlewait", () => {
  const p = buildBasiliskPrefs();
  expect(p).toContain("rom /rom\n");
  expect(p).toContain("disk /disk0\n");
  expect(p).toContain("screen win/640/480\n");
  expect(p).toContain("ramsize 16777216\n");
  expect(p).toContain("idlewait true\n");
  expect(p).toContain("nocdrom true\n");
  expect(p).toContain("nosound true\n");
  expect(p).toContain("ether js\n");
});

test("custom screen and ramsize", () => {
  const p = buildBasiliskPrefs({ screenW: 800, screenH: 600, ramsize: 32 << 20, nosound: false });
  expect(p).toContain("screen win/800/600\n");
  expect(p).toContain("ramsize 33554432\n");
  expect(p).toContain("nosound false\n");
});

test("extra disks become additional disk prefs lines", () => {
  const p = buildBasiliskPrefs({ extraDisks: ["/Infinite HD"] });
  expect(p).toContain("disk /disk0\n");
  expect(p).toContain("disk /Infinite HD\n");
});
