import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDumpGuard } from "./core-dumps.ts";

test("private memory is left out until the last hold ends", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-dumps-"));
  const filter = join(folder, "coredump_filter");
  // As the kernel gives it, without "0x".
  writeFileSync(filter, "00000033\n");
  const now = () => readFileSync(filter, "utf8");
  const hold = createDumpGuard(filter);
  const [first, second] = [hold(), hold()];
  expect(now()).toBe("0x12");
  first();
  first();
  expect(now()).toBe("0x12");
  second();
  expect(now()).toBe("0x00000033");
  rmSync(folder, { recursive: true });
});

test("a question that is called off holds nothing on", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-dumps-"));
  const filter = join(folder, "coredump_filter");
  writeFileSync(filter, "00000033\n");
  const now = () => readFileSync(filter, "utf8");
  const hold = createDumpGuard(filter);
  const question = new AbortController();
  const release = hold(question.signal);
  expect(now()).toBe("0x12");
  question.abort();
  expect(now()).toBe("0x00000033");
  // The kernel never gives it back with the "0x" it was told with.
  writeFileSync(filter, "00000033\n");
  // One that was let go of already takes nothing from another.
  const other = hold();
  release();
  hold(question.signal)();
  expect(now()).toBe("0x12");
  other();
  expect(now()).toBe("0x00000033");
  rmSync(folder, { recursive: true });
});

test("a computer without it goes on", () => {
  createDumpGuard("/nowhere/coredump_filter")()();
});
