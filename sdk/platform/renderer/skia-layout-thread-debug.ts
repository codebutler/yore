import { requiredValue as checkedInvariant } from "../required-value.ts";
// Layout-thread watch (#1974) — which windows lay out in a worker, and what
// it costs each side.
//
//   localStorage["yore.skia.layoutThreadDebug"] = "1"   // then reload
//   yoreSkiaLayout.dump()       // one row per threaded window
//   yoreSkiaLayout.verify(true) // also lay out each delta's inputs here and
//                               // count nodes that differ (costs main time)
//   yoreSkiaLayout.reset()
//
// `[skia-layoutThread]` lines name escalations, worker starts and deaths,
// and every synchronous fallback with its reason. The setting itself is
// localStorage["yore.skia.layoutThread"] = "auto" | "always" | "off".
import { storageHost } from "../storage-host.ts";
import { layoutThreadCount, setLayoutThreadTrace } from "./skia-layout-thread.ts";
import {
  layoutThreadMode,
  setThreadedLayoutDebug,
  type ThreadedLayoutStats,
} from "./threaded-scene-layout.ts";

const FLAG = "yore.skia.layoutThreadDebug";
let installed: boolean | undefined;

function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return checkedInvariant(
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))],
    "required sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]",
  );
}
const round = (ms: number) => Math.round(ms * 10) / 10;

/** Install the watch when the flag is set; answers whether it is on. Cheap
 *  after the first call. */
export function layoutThreadDebug(): boolean {
  if (installed !== undefined) return installed;
  try {
    installed = storageHost().local.get(FLAG) === "1";
  } catch {
    installed = false; // no storage bound (a headless test)
  }
  if (!installed) return false;
  const windows = new Set<ThreadedLayoutStats>();
  let verify = false;
  const trace = (line: string) => {
    console.info(`[skia-layoutThread] ${line}`);
  };
  setLayoutThreadTrace(trace);
  const observe = (_: unknown, stats: ThreadedLayoutStats) => {
    windows.add(stats);
    trace(
      `window #${String(stats.window)} lays out on worker ${String(stats.thread)} (${String(stats.nodes)} nodes)`,
    );
  };
  setThreadedLayoutDebug(observe, verify);
  const rows = () =>
    [...windows].map((stats) => ({
      window: stats.window,
      thread: stats.thread,
      nodes: stats.nodes,
      requests: stats.requests,
      waited: stats.waited,
      deltas: stats.deltas,
      dropped: stats.dropped,
      full: stats.full,
      avgChanged: stats.deltas ? Math.round(stats.changedNodes / stats.deltas) : 0,
      workerMedMs: round(percentile(stats.workerMs, 0.5)),
      workerP95Ms: round(percentile(stats.workerMs, 0.95)),
      workerWorstMs: round(Math.max(0, ...stats.workerMs)),
      roundTripMedMs: round(percentile(stats.roundTripMs, 0.5)),
      roundTripP95Ms: round(percentile(stats.roundTripMs, 0.95)),
      mainMs: round(stats.mainMs),
      settles: stats.settles,
      settleReasons: Object.fromEntries(stats.settleReasons),
      verified: stats.verified,
      mismatches: stats.mismatches,
      failed: stats.failed,
    }));
  (globalThis as { yoreSkiaLayout?: unknown }).yoreSkiaLayout = {
    rows,
    dump() {
      console.log(
        `[skia-layoutThread] mode ${layoutThreadMode()}, ${String(layoutThreadCount())} worker(s), ` +
          `${String(windows.size)} threaded window(s)`,
      );
      console.table(rows());
      return rows();
    },
    verify(on: boolean) {
      verify = on;
      setThreadedLayoutDebug(observe, verify);
      return verify;
    },
    reset() {
      for (const stats of windows) {
        stats.requests = stats.waited = stats.deltas = stats.dropped = stats.full = 0;
        stats.changedNodes = stats.settles = stats.verified = stats.mismatches = 0;
        stats.mainMs = 0;
        stats.settleReasons.clear();
        stats.workerMs.length = 0;
        stats.roundTripMs.length = 0;
      }
    },
  };
  trace(`watching (${FLAG}); mode ${layoutThreadMode()}`);
  return true;
}
