// A program of the system's that an app of Yore's starts and then leaves to
// itself: an emulator, a Windows program. It runs in a systemd scope of its
// own, which holds whatever it starts in turn, so it goes on when the app
// ends, can be found again by name, and is ended whole.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { scopeArguments, scopeName, systemdRelease } from "../scopes.ts";

/** What a program may have at most, with all it starts. */
export interface GuestLimits {
  readonly memoryBytes: number;
  readonly swapBytes: number;
  /** Processes and threads. */
  readonly tasks: number;
}
/** The one that was hit. */
export type GuestLimit = "memory" | "tasks";

export interface GuestStart {
  /** Its scope, from `guestUnit`. */
  readonly unit: string;
  /** What the system's own tools call it. */
  readonly description: string;
  readonly command: readonly string[];
  readonly folder: string;
  /** All of it: `childEnvironment` (pty.ts) is what a program of the session
   *  has. */
  readonly environment: Readonly<Record<string, string>>;
  /** Open files it finds as 3, 4, … They stay the caller's to close. */
  readonly files?: readonly number[];
  /** A program that hits one is ended. */
  readonly limits?: GuestLimits;
}

export interface GuestEnd {
  /** Null: it was stopped, or ended itself with a signal. */
  readonly code: number | null;
  /** The last it said about what went wrong. */
  readonly said: string;
  /** Null: it hit none. */
  readonly limit: GuestLimit | null;
}

export interface Guest {
  readonly unit: string;
  readonly ended: Promise<GuestEnd>;
}

const SAID_BYTES = 4096;
/** How often one that was not started from here is looked for. */
const LOOK_MS = 2000;

/** How the names of the scopes of the program `id` begin. */
export const guestPrefix = (id: string) =>
  scopeName(id, "", "yoreguest").slice(0, -".scope".length);

/** A name for the scope the program `id` is about to be started in. */
export const guestUnit = (id: string) => scopeName(id, randomBytes(4).toString("hex"), "yoreguest");

/** What `systemd-run` itself needs to reach the user's services. */
export function sessionEnvironment(): Record<string, string> {
  return {
    PATH: "/usr/local/bin:/usr/bin",
    ...namedEnvironment("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"),
  };
}

/** Those of the session's environment that are there. */
export function namedEnvironment(...names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

const GB = 1024 ** 3;
/** Far above what a game needs, and low enough that the desktop goes on: 2 GB of
 *  the computer's `memory` are left to it, or half where there is little. */
export const roomyLimits = (memory = totalmem()): GuestLimits => ({
  memoryBytes: Math.floor(Math.max(memory - 2 * GB, memory / 2)),
  swapBytes: 2 * GB,
  tasks: 2048,
});

const OUT_OF_MEMORY = "yore-guest: out of memory";
/** Runs the program and says so when the kernel ended something of it for its
 *  memory: the scope, which knows, is gone at once. Asked to end, it waits for
 *  the program, which is asked too. */
const TELL = `
trap : TERM INT HUP
"$@"
code=$?
group=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
if grep -q '^oom_kill [1-9]' "$group/memory.events" 2>/dev/null; then echo "$0" >&2; fi
exit "$code"
`;

/** The code a program ended with; null when a signal ended it, as when it is
 *  stopped. The shell around it (`TELL`) says 128 and the signal's number. */
export const endCode = (code: number | null): number | null =>
  code !== null && code > 128 && code <= 128 + 64 ? null : code;

/** Which limit a scope hit, by the kernel's `memory.events` and `pids.events`. */
export function limitIn(memory: string, pids: string): GuestLimit | null {
  if (/^oom_kill [1-9]/m.test(memory)) return "memory";
  return /^max [1-9]/m.test(pids) ? "tasks" : null;
}

function limitHit(unit: string): GuestLimit | null {
  const read = (name: string) => {
    try {
      return readFileSync(join(scopesFolder(), unit, name), "utf8");
    } catch {
      return ""; // it has just ended, or not begun
    }
  };
  return limitIn(read("memory.events"), read("pids.events"));
}

/** Resolves once it runs; rejects when it cannot be started. */
export async function startGuest(guest: GuestStart): Promise<Guest> {
  const { unit, description, command, folder, environment, files = [], limits } = guest;
  const child = spawn(
    "systemd-run",
    scopeArguments(
      unit,
      description,
      limits ? ["sh", "-c", TELL, OUT_OF_MEMORY, ...command] : command,
      await systemdRelease("systemd-run"),
      limits && [
        `MemoryMax=${String(limits.memoryBytes)}`,
        `MemorySwapMax=${String(limits.swapBytes)}`,
        `TasksMax=${String(limits.tasks)}`,
      ],
    ),
    {
      cwd: folder,
      detached: true,
      stdio: ["ignore", "ignore", "pipe", ...files],
      env: { ...environment },
    },
  );
  let said = "";
  child.stderr?.on("data", (bytes: Uint8Array) => {
    said = (said + new TextDecoder().decode(bytes)).slice(-SAID_BYTES);
  });
  let limit: GuestLimit | null = null;
  // The kernel ends one process that takes too much memory, and none for their
  // number. What is left of the program goes too.
  const looking =
    limits &&
    setInterval(() => {
      limit = limitHit(unit);
      if (!limit) return;
      clearInterval(looking);
      stopGuest(unit).catch((error: unknown) => {
        console.warn(`[programs] ${unit} hit a limit and goes on:`, String(error));
      });
    }, LOOK_MS);
  const ended = new Promise<GuestEnd>((resolve) => {
    child.once("exit", (code) => {
      clearInterval(looking);
      // What it said last may still be on its way.
      setTimeout(() => {
        if (limits && said.includes(OUT_OF_MEMORY)) limit ??= "memory";
        resolve({ code: limits ? endCode(code) : code, said: said.trim(), limit });
      }, 100);
    });
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", (error) => {
      clearInterval(looking);
      reject(error);
    });
    child.once("spawn", resolve);
  });
  child.unref();
  return { unit, ended };
}

/** Where the kernel has the groups of the user's programs: systemd's scopes,
 *  by name. */
function scopesFolder(): string {
  const user = String(process.getuid?.() ?? 0);
  return `/sys/fs/cgroup/user.slice/user-${user}.slice/user@${user}.service/app.slice`;
}

/** The scopes that run now, of those whose names begin with `prefix`. */
export function runningGuests(prefix: string): string[] {
  let names: string[];
  try {
    names = readdirSync(scopesFolder());
  } catch {
    // Nothing of the user's ever ran in one.
    return [];
  }
  return names.filter((name) => name.startsWith(prefix) && name.endsWith(".scope"));
}

/** Resolves when nothing of it runs any more, whoever started it. */
export async function watchGuest(unit: string, signal?: AbortSignal): Promise<void> {
  while (!signal?.aborted && runningGuests(unit).length)
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
}

/** Ends it with all it started: asked first, and made to after a while. */
export async function stopGuest(unit: string): Promise<void> {
  try {
    await promisify(execFile)("systemctl", ["--user", "stop", unit], { timeout: 100_000 });
  } catch (error) {
    // It may have ended by itself meanwhile.
    if (runningGuests(unit).length) throw error;
  }
}
