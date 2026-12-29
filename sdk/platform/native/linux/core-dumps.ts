// What a crash writes to the disk (core(5)). While a password is typed or
// kept here, that leaves the program's own memory out, where it is; the rest
// (which libraries, where it stood) stays in.
import { readFileSync, writeFileSync } from "node:fs";

const FILTER = "/proc/self/coredump_filter";
/** Private memory: a program's own, of files, of huge pages and of DAX. */
const PRIVATE = 0x01 | 0x04 | 0x20 | 0x80;

/** Dumps leave private memory out until every returned function has run, or
 *  what it was called with is aborted: a question that is called off never
 *  answers. */
export function createDumpGuard(filter: string): (until?: AbortSignal) => () => void {
  let holds = 0;
  let before = "";
  const write = (value: string) => {
    try {
      writeFileSync(filter, value);
    } catch {
      // No such kernel, or none that lets it be changed.
    }
  };
  return (until) => {
    if (until?.aborted) return () => {};
    if (holds++ === 0)
      try {
        before = readFileSync(filter, "utf8").trim();
        write(`0x${(Number.parseInt(before, 16) & ~PRIVATE).toString(16)}`);
      } catch {
        before = "";
      }
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      until?.removeEventListener("abort", release);
      if (--holds === 0 && before) write(`0x${before}`);
    };
    until?.addEventListener("abort", release);
    return release;
  };
}

/** A program started meanwhile takes this over; nothing of it is lost but
 *  what its own dump would hold. */
export const keepOutOfDumps = createDumpGuard(FILTER);
