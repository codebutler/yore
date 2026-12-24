// Who is at the other end of a bus name, by what a program cannot say of
// itself: the bus knows its process, and the kernel the file that runs in it.
//
// It holds against another program, not against one of the same user that goes
// to lengths: that may start the real file with code of its own in it, or
// trace it.
import { readFileSync } from "node:fs";
import { readFile, readlink, stat } from "node:fs/promises";
import type { DBusConnection } from "./dbus/connection.ts";
import { senderPid } from "./desktop-bus.ts";

export interface BusPeer {
  /** The process, told from a later one of the same number. */
  readonly process: string;
  /** The whole path of its program; "" when it cannot be read. */
  readonly program: string;
  /** Only the system's administrator can have put that file there. */
  readonly installed: boolean;
}

/** When process `pid` started, in the kernel's ticks. */
async function startOf(pid: number, proc: string): Promise<string> {
  const line = await readFile(`${proc}/${String(pid)}/stat`, "utf8");
  // Field 22 of the line, 19 after the name.
  return line.slice(line.lastIndexOf(")") + 2).split(" ")[19] ?? "";
}

/** When a peer's `process` started, in milliseconds since 1970; 0 when the
 *  kernel does not tell how long it runs. */
export function processStart(process: string, proc = "/proc", now = Date.now()): number {
  // The kernel shows a hundred ticks a second, whatever it counts itself.
  const sinceBoot = Number(process.split("@")[1]) * 10;
  try {
    // Not os.uptime(): that is rounded up to whole seconds.
    const [uptime] = readFileSync(`${proc}/uptime`, "utf8").split(" ");
    return Math.round(now - Number(uptime) * 1000 + sinceBoot);
  } catch {
    return 0;
  }
}

/** Null for one that is gone. */
export async function busPeer(
  bus: DBusConnection,
  sender: string,
  proc = "/proc",
): Promise<BusPeer | null> {
  try {
    const pid = await senderPid(bus, sender);
    const started = await startOf(pid, proc);
    const link = `${proc}/${String(pid)}/exe`;
    let program = "";
    let installed = false;
    try {
      program = await readlink(link);
      // The path alone could be of a file tree the program made for itself:
      // it has to lead to the same file here.
      const [running, here] = await Promise.all([stat(link), stat(program)]);
      installed =
        running.ino === here.ino &&
        running.dev === here.dev &&
        here.uid === 0 &&
        (here.mode & 0o022) === 0;
    } catch {
      // Deleted since, or another user's.
    }
    if ((await startOf(pid, proc)) !== started) return null;
    return { process: `${String(pid)}@${started}`, program, installed };
  } catch {
    return null;
  }
}
