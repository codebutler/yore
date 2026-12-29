// Turning what the computer says about its processes into rows: the share
// of a processor each used since the last look, and the totals. Pure.
import type { SystemProcess } from "../../sdk/system/processes.ts";

export interface SystemProcessRow extends SystemProcess {
  /** Percent of one processor, since the look before. */
  readonly cpu: number;
}

/** The rows of the newest look. `elapsed` is the seconds since `before`,
 *  whose processes are matched by id and name (an id is used again). */
export function systemProcessRows(
  now: readonly SystemProcess[],
  before: readonly SystemProcess[],
  elapsed: number,
): SystemProcessRow[] {
  const used = new Map(before.map((process) => [process.pid, process]));
  return now.map((process) => {
    const last = used.get(process.pid);
    const spent = last?.name === process.name ? process.seconds - last.seconds : 0;
    return { ...process, cpu: elapsed > 0 ? Math.max(0, (100 * spent) / elapsed) : 0 };
  });
}
