// The programs running on this computer, where Yore runs on one: Internals'
// Processes tab. In a browser there is nothing but Yore's own apps
// (`listRunningProcesses` in apps.ts).
//
// TypeScript only: a script does not see or end the user's programs.

import { processHost, type SystemProcess } from "../platform/processes.ts";

export type { SystemProcess };

/** Whether this computer's programs can be listed. */
export function hasSystemProcesses(): boolean {
  return processHost() !== null;
}

export function systemProcesses(): Promise<readonly SystemProcess[]> {
  return processHost()?.list() ?? Promise.resolve([]);
}

/** Asks program `pid` to end; `force` ends it without asking. */
export function endSystemProcess(pid: number, force = false): void {
  processHost()?.end(pid, force);
}
