import { expect, test } from "bun:test";
import { parseMemory, parseStat } from "./processes.ts";
import { parseVolume } from "./volume.ts";

test("a process's name may hold spaces and parentheses", () => {
  const line = `42 (tmux: (server) x) S 1 42 42 0 -1 4194304 900 0 0 0 250 50 0 0 20 0 1 0 77 1 2 3`;
  expect(parseStat(line)).toEqual({ name: "tmux: (server) x", seconds: 3 });
  expect(parseStat("")).toBeNull();
});

test("memory is what is resident, and none for a part of the kernel", () => {
  expect(parseMemory("Name:\tcalc\nVmRSS:\t   2048 kB\n")).toBe(2 * 1024 * 1024);
  expect(parseMemory("Name:\tkthreadd\n")).toBe(0);
});

test("the volume is read as wpctl says it", () => {
  expect(parseVolume("Volume: 0.40\n")).toEqual({ volume: 0.4, muted: false });
  expect(parseVolume("Volume: 1.30 [MUTED]\n")).toEqual({ volume: 1, muted: true });
  expect(parseVolume("")).toBeNull();
});
