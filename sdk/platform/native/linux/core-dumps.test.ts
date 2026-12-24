import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDumpGuard } from "./core-dumps.ts";

test("private memory is left out for good, and only of this program", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-dumps-"));
  const filter = (pid: number | "self") => join(folder, String(pid));
  const now = (pid: number | "self") => readFileSync(filter(pid), "utf8");
  // As the kernel gives it, without "0x".
  writeFileSync(filter("self"), "00000033\n");
  const guard = createDumpGuard(filter);
  // Nothing was changed yet, so a program has nothing to be given back.
  writeFileSync(filter(7), "00000033\n");
  guard.letDump(7);
  expect(now(7)).toBe("00000033\n");
  guard.keepOut();
  expect(now("self")).toBe("0x12");
  // The kernel says it its own way; what was there first is still known.
  writeFileSync(filter("self"), "00000012\n");
  guard.keepOut();
  expect(now("self")).toBe("00000012\n");
  writeFileSync(filter(8), "00000012\n");
  guard.letDump(8);
  expect(now(8)).toBe("0x00000033");
  expect(now("self")).toBe("00000012\n");
  rmSync(folder, { recursive: true });
});

test("a computer without it goes on", () => {
  const guard = createDumpGuard(() => "/nowhere/coredump_filter");
  guard.keepOut();
  guard.letDump(1);
});
