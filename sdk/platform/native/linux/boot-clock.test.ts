import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootClock } from "./boot-clock.ts";

let proc = "";
beforeEach(() => {
  proc = mkdtempSync(join(tmpdir(), "yore-clock-"));
});
afterEach(() => {
  rmSync(proc, { recursive: true, force: true });
});

test("the computer tells which start this is, and how long ago", () => {
  mkdirSync(join(proc, "sys/kernel/random"), { recursive: true });
  writeFileSync(join(proc, "uptime"), "100.25 350.00\n");
  expect(bootClock(proc)).toBeNull();
  writeFileSync(join(proc, "sys/kernel/random/boot_id"), "0d5cbd1c-3d2a\n");
  expect(bootClock(proc)).toEqual({ boot: "0d5cbd1c-3d2a", since: 100_250 });
});
