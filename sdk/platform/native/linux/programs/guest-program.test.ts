import { expect, test } from "bun:test";
import { scopeName } from "../scopes.ts";
import { endCode, guestPrefix, guestUnit, limitIn, roomyLimits } from "./guest-program.ts";

test("a guest is told from the app that starts it, under the same entry of the Start menu", () => {
  const id = "executor.browser";
  // The desktop starts the entry's command, which is the app.
  expect(scopeName(id, "53fa6867").startsWith(guestPrefix(id))).toBe(false);
  expect(guestUnit(id).startsWith(guestPrefix(id))).toBe(true);
  // Its id stays where systemd and the portals read it.
  expect(guestUnit(id)).toMatch(/^app-[^-]+-executor\.browser-[0-9a-f]+\.scope$/);
  expect(guestUnit("executor.browser2").startsWith(guestPrefix(id))).toBe(false);
});

test("the limit that a program hit is told from the kernel's counts", () => {
  const memory = (kills: number) =>
    `low 0\nhigh 0\nmax 65\noom 1\noom_kill ${String(kills)}\noom_group_kill 0\n`;
  // Its memory was full, and what it did not need was let go: no one was ended.
  expect(limitIn(memory(0), "max 0\n")).toBeNull();
  expect(limitIn(memory(1), "max 0\n")).toBe("memory");
  expect(limitIn(memory(0), "max 12\n")).toBe("tasks");
  expect(limitIn("", "")).toBeNull(); // it is gone
});

test("a program leaves the desktop some memory, and has half of it at least", () => {
  const GB = 1024 ** 3;
  expect(roomyLimits(16 * GB).memoryBytes).toBe(14 * GB);
  expect(roomyLimits(2 * GB).memoryBytes).toBe(GB);
});

test("a program that was stopped has no code, whatever the shell around it says", () => {
  expect(endCode(143)).toBeNull(); // SIGTERM
  expect(endCode(137)).toBeNull(); // SIGKILL
  expect(endCode(null)).toBeNull();
  for (const code of [0, 1, 53, 127, 255]) expect(endCode(code)).toBe(code);
});
