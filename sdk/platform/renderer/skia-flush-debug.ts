// Skia layout-flush watch — how often a tree relays out, and who asks.
//
//   localStorage["yore.skia.flushDebug"] = "1"   // then reload
//   yoreSkiaFlush.reset()                        // start a sample
//   yoreSkiaFlush.dump()                         // flushes, skips, ms, callers
//   YORE_SKIA_FLUSH_DEBUG=1                      // the same, in a native host
//                                                // (its root binds the switch)
//
// Why it exists: every geometry read on a Skia tree (`rect`, `visualRect`,
// a hit test, the desktop's per-root `measure`) calls `SkiaTree.flush()`.
// Before flush skipped unchanged inputs, one pointer move over Wrench's form
// designer ran 19 full relayouts of its 673-node tree (~95 of 123 ms), and
// the whole desktop crawled. This counts real flushes against skipped ones
// and names the callers, so a regression shows up as a number.

import { storageHost } from "../storage-host.ts";
import { ScrollPlacement } from "./layout-delta.ts";

const FLAG = "yore.skia.flushDebug";

interface FlushStats {
  flushes: number;
  skipped: number;
  ms: number;
  nodes: number;
  /** Boxes a synchronous layout laid out, and why each flush laid out more
   *  than its restyled boxes (`EngineSceneLayout.lastFlushLay`). */
  laid: number;
  lay: Map<string, number>;
  /** Nodes placed under a scroll when read, by the reader that first asked. */
  placed: Map<string, number>;
  callers: Map<string, number>;
  /** Time by phase, ms, and tallies (`n:` keys), by the mark they fell
   *  under (`markFlushSegment`; "" before the first): the layout's own
   *  phases (`EngineSceneLayout.lastFlushPhases`) and the tree's
   *  (`noteFlushPhase`). */
  phases: Map<string, Map<string, number>>;
  mark: string;
}

let stats: FlushStats | null | undefined;

// The sample of a watch whose switch was unbound since. A host's seam
// releases can run before its exit handler dumps the watch (a standalone
// app's frame profile), so the dump still reports what was collected.
let ended: FlushStats | null = null;

/** Stop counting: the answer is decided again on the next flush, and the
 *  sample so far stays for `dump()`. */
function decideAgain(): void {
  if (stats) ended = stats;
  stats = undefined;
}

// A host's own switch (native: `YORE_SKIA_FLUSH_DEBUG=1`), bound by its root
// like the output-damage kill switch: this module never reads a host's
// environment itself.
let boundSwitch: (() => boolean) | null = null;

/** Bind a host's own switch for the watch (`on()` true turns it on), beside
 *  the storage key. Bind it before the first Skia flush: the answer is
 *  decided then and kept (binding or unbinding decides it again). Returns
 *  the unbind. */
export function bindFlushDebugSwitch(on: () => boolean): () => void {
  boundSwitch = on;
  decideAgain();
  return () => {
    if (boundSwitch !== on) return;
    boundSwitch = null;
    decideAgain();
  };
}

function enabled(): FlushStats | null {
  if (stats !== undefined) return stats;
  let on = boundSwitch?.() === true;
  try {
    on ||= storageHost().local.get(FLAG) === "1";
  } catch {
    // No storage bound (a headless test): only a bound switch turns the
    // watch on. The answer is kept, so a host must bind storage (or its
    // switch) before its first Skia flush for the flag to work there (the
    // browser boot does).
  }
  stats = on ? fresh() : null;
  if (stats) {
    ended = null;
    install();
  }
  return stats;
}

function fresh(): FlushStats {
  return {
    flushes: 0,
    skipped: 0,
    ms: 0,
    nodes: 0,
    laid: 0,
    lay: new Map(),
    placed: new Map(),
    callers: new Map(),
    phases: new Map(),
    mark: "",
  };
}

function install(): void {
  ScrollPlacement.onPlace = () => {
    if (!stats) return;
    const at = placer();
    stats.placed.set(at, (stats.placed.get(at) ?? 0) + 1);
  };
  (globalThis as { yoreSkiaFlush?: unknown }).yoreSkiaFlush = {
    reset() {
      ended = null;
      stats = fresh();
    },
    dump() {
      const s = stats ?? ended;
      if (!s) throw new Error("Skia flush diagnostics are not initialized");
      const callers = [...s.callers].sort((a, b) => b[1] - a[1]).slice(0, 20);
      const summary = {
        flushes: s.flushes,
        skipped: s.skipped,
        ms: Math.round(s.ms * 10) / 10,
        avgNodes: s.flushes ? Math.round(s.nodes / s.flushes) : 0,
        avgLaid: s.flushes ? Math.round(s.laid / s.flushes) : 0,
        lay: Object.fromEntries(s.lay),
      };
      console.log("[skia-flush]", summary);
      console.table(callers.map(([caller, count]) => ({ caller, count })));
      const phases = Object.fromEntries(
        [...s.phases].map(([mark, values]) => [
          mark,
          Object.fromEntries(
            [...values]
              .sort((a, b) => b[1] - a[1])
              .map(([phase, value]) => [phase, Math.round(value * 100) / 100]),
          ),
        ]),
      );
      if (s.phases.size) console.log("[skia-flush] phases", JSON.stringify(phases));
      const placed = [...s.placed].sort((a, b) => b[1] - a[1]).slice(0, 20);
      if (placed.length)
        console.table(placed.map(([reader, count]) => ({ placedBy: reader, count })));
      return { ...summary, callers, phases };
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

/** The two frames above a layout's `get` that placed a node (below it:
 *  this, the watch's hook, `ScrollPlacement.node` and the layout's `get`). */
function placer(): string {
  return (new Error().stack ?? "")
    .split("\n")
    .slice(5, 7)
    .map((line) => {
      const m = /at (?:(\S+) )?\(?(?:.*\/)?([^/\s]+):(\d+):\d+\)?/.exec(line);
      return m ? `${m[1] ?? "?"}@${m[2] ?? ""}:${m[3] ?? ""}` : "?";
    })
    .join("<");
}

/** Records a flush the tree skipped because its layout inputs were unchanged. */
export function noteSkippedFlush(): void {
  const s = enabled();
  if (!s) return;
  s.skipped++;
}

/** Records a real flush: its duration and how many nodes the tree laid out
 *  (and, for a synchronous layout, how many boxes it placed and why). */
export function noteFlush(
  ms: number,
  nodes: number,
  lay?: { readonly laid: number; readonly reason: string },
  phases?: ReadonlyMap<string, number> | null,
): void {
  const s = enabled();
  if (!s) return;
  s.flushes++;
  s.ms += ms;
  s.nodes += nodes;
  if (lay) {
    s.laid += lay.laid;
    s.lay.set(lay.reason, (s.lay.get(lay.reason) ?? 0) + 1);
  }
  if (phases) for (const [phase, value] of phases) addPhase(s, phase, value);
  const at = caller();
  s.callers.set(at, (s.callers.get(at) ?? 0) + 1);
}

function addPhase(s: FlushStats, phase: string, value: number): void {
  let values = s.phases.get(s.mark);
  if (!values) {
    values = new Map<string, number>();
    s.phases.set(s.mark, values);
  }
  values.set(phase, (values.get(phase) ?? 0) + value);
}

/** Charges `ms` (or a count, for an `n:` key) outside the layout's flush to
 *  `phase`: what follows layout on the frame path (scroll metrics,
 *  observers). */
export function noteFlushPhase(phase: string, value: number): void {
  const s = enabled();
  if (s) addPhase(s, phase, value);
}

/** Phases noted from now on fall under `mark` (a driver's segment). */
export function markFlushSegment(mark: string): void {
  const s = enabled();
  if (s) s.mark = mark;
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
