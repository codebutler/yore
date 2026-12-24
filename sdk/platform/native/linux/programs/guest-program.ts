// A program of the system's that an app of Yore's starts and then leaves to
// itself: an emulator, a Windows program. It runs in a systemd scope of its
// own, which holds whatever it starts in turn, so it goes on when the app
// ends, can be found again by name, and is ended whole.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { promisify } from "node:util";
import { scopeArguments, scopeName, systemdRelease } from "../scopes.ts";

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
}

export interface GuestEnd {
  /** Null: it was stopped, or ended itself with a signal. */
  readonly code: number | null;
  /** The last it said about what went wrong. */
  readonly said: string;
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
export const guestUnit = (id: string) =>
  scopeName(id, randomBytes(4).toString("hex"), "yoreguest");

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

/** Resolves once it runs; rejects when it cannot be started. */
export async function startGuest(guest: GuestStart): Promise<Guest> {
  const { unit, description, command, folder, environment, files = [] } = guest;
  const child = spawn(
    "systemd-run",
    scopeArguments(unit, description, command, await systemdRelease("systemd-run")),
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
  const ended = new Promise<GuestEnd>((resolve) => {
    child.once("exit", (code) => {
      // What it said last may still be on its way.
      setTimeout(() => {
        resolve({ code, said: said.trim() });
      }, 100);
    });
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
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
