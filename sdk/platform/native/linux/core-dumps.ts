// What a crash writes to the disk (core(5)). From the first password typed or
// kept here on, that leaves the program's own memory out, where it is; the
// rest (which libraries, where it stood) stays in.
import { readFileSync, writeFileSync } from "node:fs";

const filterOf = (pid: number | "self") => `/proc/${String(pid)}/coredump_filter`;
/** Private memory: a program's own, of files, of huge pages and of DAX. */
const PRIVATE = 0x01 | 0x04 | 0x20 | 0x80;

export interface DumpGuard {
  /** Dumps leave private memory out from now until the program ends. There is
   *  no way back: a string cannot be wiped, so a password that was here may
   *  still be in memory at any later moment. */
  keepOut(): void;
  /** A program just started from here took the filter over, and has no password
   *  of ours: its dumps are its own again. */
  letDump(pid: number): void;
}

export function createDumpGuard(filter = filterOf): DumpGuard {
  let before: string | null = null;
  const write = (path: string, value: string) => {
    try {
      writeFileSync(path, value);
    } catch {
      // No such kernel, none that lets it be changed, or a program that ended.
    }
  };
  return {
    keepOut() {
      if (before !== null) return;
      try {
        before = readFileSync(filter("self"), "utf8").trim();
      } catch {
        before = "";
      }
      if (before)
        write(filter("self"), `0x${(Number.parseInt(before, 16) & ~PRIVATE).toString(16)}`);
    },
    letDump(pid) {
      if (before) write(filter(pid), `0x${before}`);
    },
  };
}

const guard = createDumpGuard();
export const keepOutOfDumps = (): void => {
  guard.keepOut();
};
export const letDump = (pid: number): void => {
  guard.letDump(pid);
};
