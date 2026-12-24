// The computer's processes, from /proc.
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import type { ProcessHost, SystemProcess } from "../../processes.ts";

/** Clock ticks a second in /proc's times: fixed for programs on Linux. */
const TICKS = 100;

/** Reads a `/proc/<pid>/stat` line. The name is in parentheses and may hold
 *  spaces and parentheses of its own. */
export function parseStat(line: string): { name: string; seconds: number } | null {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const fields = line.slice(close + 2).split(" ");
  // utime and stime: fields 14 and 15 of the line, 11 and 12 after the name.
  const seconds = (Number(fields[11]) + Number(fields[12])) / TICKS;
  return Number.isFinite(seconds) ? { name: line.slice(open + 1, close), seconds } : null;
}

/** Resident memory in bytes, from `/proc/<pid>/status`. A part of the kernel
 *  has none. */
export function parseMemory(status: string): number {
  return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1024;
}

/** How long ago process `pid` started, in ms; null when it is gone. */
export function processAge(pid: number, root = "/proc"): number | null {
  try {
    const line = readFileSync(`${root}/${String(pid)}/stat`, "utf8");
    const up = Number(readFileSync(`${root}/uptime`, "utf8").split(" ")[0]);
    // starttime: field 22 of the line, 19 after the name.
    const started = Number(line.slice(line.lastIndexOf(")") + 2).split(" ")[19]) / TICKS;
    const age = (up - started) * 1000;
    return Number.isFinite(age) ? Math.max(0, age) : null;
  } catch {
    return null;
  }
}

async function read(root: string, pid: number, uid: number): Promise<SystemProcess | null> {
  const folder = `${root}/${String(pid)}`;
  try {
    const [line, status, command, info] = await Promise.all([
      readFile(`${folder}/stat`, "utf8"),
      readFile(`${folder}/status`, "utf8"),
      readFile(`${folder}/cmdline`, "utf8"),
      stat(folder),
    ]);
    const parsed = parseStat(line);
    const memory = parseMemory(status);
    // A thread of the kernel's is no program.
    if (!parsed || !memory) return null;
    const started = command.split("\0").join(" ").trim();
    return {
      pid,
      ...parsed,
      command: started || parsed.name,
      mine: info.uid === uid,
      memory,
    };
  } catch {
    // It ended while it was read.
    return null;
  }
}

export function linuxProcessHost(uid: number, root = "/proc"): ProcessHost {
  return {
    async list() {
      const pids = (await readdir(root)).filter((name) => /^\d+$/.test(name)).map(Number);
      const found = await Promise.all(pids.map((pid) => read(root, pid, uid)));
      return found.filter((process) => process !== null);
    },
    end(pid, force) {
      process.kill(pid, force ? "SIGKILL" : "SIGTERM");
    },
  };
}
