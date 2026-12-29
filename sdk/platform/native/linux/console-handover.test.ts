import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consoleIsOurs } from "./console-handover.ts";

let proc = "";
afterEach(() => {
  rmSync(proc, { recursive: true, force: true });
});

/** The processes of a computer, by pid: name and login; ours is "self". */
function computer(processes: Readonly<Record<string, readonly [string, string]>>) {
  proc = mkdtempSync(join(tmpdir(), "yore-proc-"));
  for (const [pid, [name, login]] of Object.entries(processes)) {
    mkdirSync(join(proc, pid));
    writeFileSync(join(proc, pid, "comm"), `${name}\n`);
    const cgroup = login ? `user-1000.slice/session-${login}.scope` : "user@1000.service/app.slice";
    writeFileSync(join(proc, pid, "cgroup"), `0::/user.slice/${cgroup}\n`);
  }
  const consoles: Readonly<Record<string, string>> = { "3": "1", "4": "1", "5": "2", "6": "0" };
  const started = performance.now();
  return consoleIsOurs({ proc, consoleOf: (login) => consoles[login] ?? "", patience: 600 }).then(
    () => performance.now() - started,
  );
}

test("a desktop waits until the one before it on its console has gone", async () => {
  setTimeout(() => {
    rmSync(join(proc, "90"), { recursive: true });
  }, 250);
  const waited = await computer({ self: ["desktop", "4"], "90": ["desktop", "3"] });
  expect(waited).toBeGreaterThan(250);
  expect(waited).toBeLessThan(590);
});

test("it does not wait for ever", async () => {
  const waited = await computer({ self: ["desktop", "4"], "90": ["desktop", "3"] });
  expect(waited).toBeGreaterThanOrEqual(600);
});

test("nor for anything else that runs", async () => {
  const waited = await computer({
    self: ["desktop", "4"],
    // Itself, what the login before left running, another user's desktop on
    // another console, and one that no console is under.
    "80": ["desktop", "4"],
    "90": ["tmux: server", "3"],
    "91": ["desktop", "5"],
    "92": ["desktop", "6"],
    "93": ["desktop", ""],
  });
  expect(waited).toBeLessThan(200);
});
