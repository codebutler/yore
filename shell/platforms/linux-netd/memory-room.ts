// Whether there is room to draw in. This process, and those that draw for it,
// share one limit (yore-netd.service). Where that room is gone the kernel slows
// all of them down, and then ends one that draws, whoever filled it.
import { readFileSync } from "node:fs";

/** What a picture may rightly take while it is drawn. (A large PDF may take
 *  twice that, and is then blamed where less than that is left.) At rest the
 *  service has to stay well below its limit less this: else no file is ever
 *  blamed. */
const ROOM = 256 * 2 ** 20;

const readText = (path: string): string => readFileSync(path, "utf8");
/** No number: it has no such limit ("max"). */
const most = (text: string) => (/^\d/.test(text) ? Number(text) : Infinity);

/** Whether less than that is left, of this service's memory or the computer's.
 *  False where neither can be read. */
export function isShortOfMemory(read: (path: string) => string = readText): boolean {
  const attempt = (look: () => number, otherwise: number): number => {
    try {
      return look();
    } catch {
      return otherwise;
    }
  };
  const ours = attempt(() => {
    const own = /^0::(\/.*)$/m.exec(read("/proc/self/cgroup"))?.[1];
    if (!own) return Infinity;
    const at = (name: string) => read(`/sys/fs/cgroup${own}/memory.${name}`);
    // What it has read of files is given back when it is needed: that is no use.
    const stat = at("stat");
    const part = (name: string) => Number(new RegExp(`^${name} (\\d+)$`, "m").exec(stat)?.[1] ?? 0);
    const swapped = attempt(() => Number(at("swap.current")), 0);
    // What came back from the swap and still has its place there is in both.
    const held = part("anon") + Math.max(0, swapped - part("swapcached"));
    return Math.min(most(at("high")), most(at("max"))) - held;
  }, Infinity);
  const free = attempt(() => {
    const kilobytes = /^MemAvailable:\s+(\d+) kB$/m.exec(read("/proc/meminfo"))?.[1];
    return kilobytes === undefined ? Infinity : Number(kilobytes) * 1024;
  }, Infinity);
  return Math.min(ours, free) < ROOM;
}
