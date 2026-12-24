// A clock that nobody can set: how long the computer runs, asleep or awake. What
// two of its times are to each other stays so when the user, or the network,
// corrects the date.
import { readFileSync } from "node:fs";

export interface BootTime {
  /** This start of the computer, told from the others. */
  readonly boot: string;
  /** Milliseconds since that start. */
  readonly since: number;
}

/** Null where the kernel does not tell. */
export function bootClock(proc = "/proc"): BootTime | null {
  try {
    // Not os.uptime(): that is rounded up to whole seconds.
    const [uptime] = readFileSync(`${proc}/uptime`, "utf8").split(" ");
    const since = Math.round(Number(uptime) * 1000);
    const boot = readFileSync(`${proc}/sys/kernel/random/boot_id`, "utf8").trim();
    return boot && Number.isFinite(since) ? { boot, since } : null;
  } catch {
    return null;
  }
}
