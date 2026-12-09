// Skia layout-flush watch — how often a tree relays out, and who asks.
//
//   localStorage["yore.skia.flushDebug"] = "1"   // then reload
//   yoreSkiaFlush.reset()                        // start a sample
//   yoreSkiaFlush.dump()                         // flushes, skips, ms, callers
//   YORE_SKIA_FLUSH_DEBUG=1                      // the same, in a native host
//
// Why it exists: every geometry read on a Skia tree (`rect`, `visualRect`,
// a hit test, the desktop's per-root `measure`) calls `SkiaTree.flush()`.
// Before flush skipped unchanged inputs, one pointer move over Wrench's form
// designer ran 19 full relayouts of its 673-node tree (~95 of 123 ms), and
// the whole desktop crawled. This counts real flushes against skipped ones
// and names the callers, so a regression shows up as a number.

import { storageHost } from "../storage-host.ts";

const FLAG = "yore.skia.flushDebug";

interface FlushStats {
  flushes: number;
  skipped: number;
  ms: number;
  nodes: number;
  callers: Map<string, number>;
}

let stats: FlushStats | null | undefined;

function enabled(): FlushStats | null {
  if (stats !== undefined) return stats;
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  try {
    stats =
      env?.["YORE_SKIA_FLUSH_DEBUG"] === "1" || storageHost().local.get(FLAG) === "1"
        ? fresh()
        : null;
  } catch {
    // No storage bound (a headless test): the watch stays off. The answer is
    // kept, so a host must bind storage before its first Skia flush for the
    // flag to work there (the browser boot does).
    stats = null;
  }
  if (stats) install();
  return stats;
}

function fresh(): FlushStats {
  return { flushes: 0, skipped: 0, ms: 0, nodes: 0, callers: new Map() };
}

function install(): void {
  (globalThis as { yoreSkiaFlush?: unknown }).yoreSkiaFlush = {
    reset() {
      stats = fresh();
    },
    dump() {
      const s = stats;
      if (!s) throw new Error("Skia flush diagnostics are not initialized");
      const callers = [...s.callers].sort((a, b) => b[1] - a[1]).slice(0, 20);
      const summary = {
        flushes: s.flushes,
        skipped: s.skipped,
        ms: Math.round(s.ms * 10) / 10,
        avgNodes: s.flushes ? Math.round(s.nodes / s.flushes) : 0,
      };
      console.log("[skia-flush]", summary);
      console.table(callers.map(([caller, count]) => ({ caller, count })));
      return { ...summary, callers };
    },
  };
}

/** The three frames above `SkiaTree.flush`, as `file.ts:line<…`. */
function caller(): string {
  return (new Error().stack ?? "")
    .split("\n")
    .slice(4, 7)
    .map((line) => /([\w.-]+\.ts):(\d+)/.exec(line)?.[0] ?? "?")
    .join("<");
}

/** Records a flush the tree skipped because its layout inputs were unchanged. */
export function noteSkippedFlush(): void {
  const s = enabled();
  if (!s) return;
  s.skipped++;
}

/** Records a real flush: its duration and how many nodes the tree laid out. */
export function noteFlush(ms: number, nodes: number): void {
  const s = enabled();
  if (!s) return;
  s.flushes++;
  s.ms += ms;
  s.nodes += nodes;
  const at = caller();
  s.callers.set(at, (s.callers.get(at) ?? 0) + 1);
}

/** Whether to time flushes at all (a clock read per flush otherwise). */
export function flushDebugEnabled(): boolean {
  return enabled() !== null;
}

/** The running totals (flushes, skips, ms), or null when the watch is off:
 *  a frame profile reads them around each pump. */
export function skiaFlushTotals(): { flushes: number; skipped: number; ms: number } | null {
  const s = enabled();
  return s ? { flushes: s.flushes, skipped: s.skipped, ms: s.ms } : null;
}
