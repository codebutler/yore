import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { busPeer, processStart } from "./bus-peer.ts";
import type { DBusConnection } from "./dbus/connection.ts";

let proc = "";
beforeEach(() => {
  proc = mkdtempSync(join(tmpdir(), "yore-peer-"));
});
afterEach(() => {
  rmSync(proc, { recursive: true, force: true });
});
const bus = { call: () => Promise.resolve([7]) } as unknown as DBusConnection;
/** Process 7, running `program`, whose name has what a name may have. */
function run(program: string, started = "42") {
  mkdirSync(join(proc, "7"), { recursive: true });
  writeFileSync(join(proc, "7/stat"), `7 (a) b) S${" 0".repeat(18)} ${started} 0`);
  rmSync(join(proc, "7/exe"), { force: true });
  symlinkSync(program, join(proc, "7/exe"));
}

test("a file of the system's is told from one a user made", async () => {
  run("/bin/ls");
  expect(await busPeer(bus, ":1.7", proc)).toEqual({
    process: "7@42",
    program: "/bin/ls",
    installed: true,
  });
  const mine = join(proc, "ls");
  writeFileSync(mine, "");
  chmodSync(mine, 0o755);
  run(mine);
  expect(await busPeer(bus, ":1.7", proc)).toMatchObject({ program: mine, installed: false });
});

test("a file that is gone, and a process that is, vouch for nothing", async () => {
  run(join(proc, "deleted"));
  expect(await busPeer(bus, ":1.7", proc)).toMatchObject({ installed: false });
  rmSync(join(proc, "7"), { recursive: true });
  expect(await busPeer(bus, ":1.7", proc)).toBeNull();
});

test("a process tells when it started", () => {
  writeFileSync(join(proc, "uptime"), "100.25 350.00\n");
  // 42 seconds after a start that was 100.25 seconds ago.
  expect(processStart("7@4200", proc, 1_000_000)).toBe(941_750);
  expect(processStart("7@4200", join(proc, "none"))).toBe(0);
});
