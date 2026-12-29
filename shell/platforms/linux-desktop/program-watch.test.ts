import { expect, test } from "bun:test";
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { crashOf, createProgramWatch, outOfMemoryKills } from "./program-watch.ts";

const entry = { id: "computer.yore.filer", name: "Files" } as DesktopEntry;

function watch() {
  const shown: string[] = [];
  const told: string[] = [];
  let kills = 2;
  let ending = false;
  return {
    shown,
    told,
    kill: () => (kills += 1),
    endSession: () => (ending = true),
    watch: createProgramWatch({
      begin({ label }) {
        shown.push(label);
        return () => shown.splice(shown.indexOf(label), 1);
      },
      vmstat: () => `pgfault 1\noom_kill ${String(kills)}\nnr 3\n`,
      crashed: (each, why) => told.push(`${each.name}: ${why}`),
      ending: () => ending,
    }),
  };
}
const how = { own: true, again: () => {} };

test("a program is starting until it has a window, or is gone", () => {
  const { watch: programs, shown } = watch();
  programs.starting({ id: "filer", label: "Files" });
  programs.starting({ id: "calc", label: "Calc" });
  programs.opened("mail");
  expect(shown).toEqual(["Files", "Calc"]);
  programs.opened("filer");
  expect(shown).toEqual(["Calc"]);
  programs.ended(entry, "calc", { code: 0, signal: null }, how);
  expect(shown).toEqual([]);
  programs.starting({ id: "calc", label: "Calc" })();
  expect(shown).toEqual([]);
});

test("a window nobody knows is the one start's that waits, when there is one", () => {
  const { watch: programs } = watch();
  expect(programs.waiting(null)).toBeNull();
  programs.starting({ id: "tux", label: "Tux" });
  expect(programs.waiting(null)?.label).toBe("Tux");
  programs.starting({ id: "calc", label: "Calc" });
  expect(programs.waiting(null)).toBeNull();
  expect(programs.waiting("calc")?.label).toBe("Calc");
  programs.opened("calc");
  expect(programs.waiting("calc")).toBeNull();
  programs.dispose();
});

test("each window ends one start of its program", () => {
  const { watch: programs, shown } = watch();
  programs.starting({ id: "text", label: "One" });
  programs.starting({ id: "text", label: "Two" });
  programs.opened("text");
  expect(shown).toEqual(["Two"]);
  programs.opened("text");
  expect(shown).toEqual([]);
  programs.dispose();
});

test("the user is told of a program that ended by itself, and why", () => {
  const { watch: programs, told, kill, endSession } = watch();
  programs.ended(entry, "filer", { code: null, signal: "SIGKILL" }, how);
  programs.ended(entry, "filer", { code: null, signal: "SIGTERM" }, how);
  programs.ended(entry, "filer", { code: 0, signal: null }, how);
  expect(told).toEqual([]);
  kill();
  programs.ended(entry, "filer", { code: null, signal: "SIGKILL" }, how);
  expect(told.splice(0).join()).toContain("ran out of memory");
  // The next one killed was not for want of memory.
  programs.ended(entry, "filer", { code: null, signal: "SIGKILL" }, how);
  expect(told).toEqual([]);
  endSession();
  programs.ended(entry, "filer", { code: null, signal: "SIGSEGV" }, how);
  expect(told).toEqual([]);
});

test("another program's exit code is its own business", () => {
  const exit = { code: 1, signal: null };
  expect(crashOf(exit, { own: false, outOfMemory: false })).toBeNull();
  expect(crashOf(exit, { own: true, outOfMemory: false })).toContain("exit code 1");
  expect(crashOf({ code: null, signal: "SIGSEGV" }, { own: false, outOfMemory: false })).toContain(
    "SIGSEGV",
  );
  expect(outOfMemoryKills("")).toBe(0);
});
