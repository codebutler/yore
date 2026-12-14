// The macOS run loop's trace: what each wait between turns was for, how long
// each turn took, and where turns and presents fall against the display
// (docs/superpowers/specs/2026-12-14-appkit-driven-native-loop-design.md,
// slice 0). It measures; it changes nothing the loop does.
//
//   YORE_NATIVE_LOOP_TRACE=1           a `[native-loop]` summary line a second
//   YORE_NATIVE_LOOP_TRACE_OUT=x.json  the whole record, written at exit
//   globalThis.yoreNativeLoop.dump()   the record so far
//
// The display's vsyncs and every window's presents come from the native
// host's passive display link (`NativeSkiaApp.vsyncs`, `presents`), on the
// native media clock, so turns are stamped on that clock too.

import { writeFileSync } from "node:fs";

/** Why a wait between turns ended. The polling loop's: a busy turn's spacing
 *  (`paced`), OS input or a draw the idle check found (`input`), work
 *  scheduled or a window invalidated while waiting (`wake`), a timer due
 *  (`scheduled`), a measuring drive's step (`drive`), the idle loop's whole
 *  turn (`turn`). The native wait's (slice 2): Bun's own event queue
 *  (`kqueue`), Bun's timer (`timeout`), a display-link tick (`link`),
 *  anything else (`other`). */
export type LoopWaitReason =
  | "paced"
  | "input"
  | "wake"
  | "scheduled"
  | "drive"
  | "turn"
  | "kqueue"
  | "timeout"
  | "link"
  | "other";

export interface LoopWait {
  /** When it began (media clock, ms) and how long it lasted. */
  readonly at: number;
  readonly asleep: number;
  readonly reason: LoopWaitReason;
}

export interface LoopTurn {
  readonly at: number;
  readonly wall: number;
  readonly busy: boolean;
  /** Since the display's last vsync when the turn began, ms (null before
   *  the link's first tick). */
  readonly phase: number | null;
}

export interface LoopPresent {
  /** When the frame was handed to the compositor, and shown (0: never). */
  readonly committed: number;
  readonly shown: number;
  /** The vsync nearest `shown` (null: none known). */
  readonly vsync: number | null;
  /** Since the last vsync when it was committed, ms (null: none known). */
  readonly commitPhase: number | null;
}

/** The part of the native app the trace reads. */
export interface LoopTraceSource {
  vsyncs(newest?: number): readonly { readonly vsync: number; readonly target: number }[];
  presents(): readonly { readonly committed: number; readonly shown: number }[];
  mediaNow(): number;
  /** The native idle wait's counters (`YORE_NATIVE_LOOP=appkit`), when it
   *  is installed: the summary prints how each second's waits ended. */
  loopStats?(): Readonly<Record<string, number>> | null;
}

/** The records kept: the newest, about three minutes of 120 Hz turns. */
export const LOOP_TRACE_KEPT = 20_000;

/** The vsync in `vsyncs` (ascending) nearest `time`, or null. */
export function nearestVsync(vsyncs: readonly number[], time: number): number | null {
  let low = 0;
  let high = vsyncs.length - 1;
  if (high < 0) return null;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((vsyncs[middle] ?? 0) < time) low = middle + 1;
    else high = middle;
  }
  const after = vsyncs[low] ?? 0;
  const before = vsyncs[low - 1];
  return before !== undefined && time - before < after - time ? before : after;
}

/** The last vsync in `vsyncs` (ascending) at or before `time`, or null. */
export function vsyncBefore(vsyncs: readonly number[], time: number): number | null {
  let found: number | null = null;
  for (let index = vsyncs.length - 1; index >= 0; index--) {
    const vsync = vsyncs[index] ?? 0;
    if (vsync <= time) {
      found = vsync;
      break;
    }
  }
  return found;
}

/** Adds the vsyncs of `incoming` newer than the newest of `known`
 *  (ascending), keeping at most `kept`. */
export function mergeVsyncs(known: number[], incoming: readonly number[], kept = 4096): void {
  const newest = known.at(-1) ?? -Infinity;
  for (const vsync of incoming) if (vsync > newest) known.push(vsync);
  if (known.length > kept) known.splice(0, known.length - kept);
}

/** Mean and standard deviation, or null for no values. */
export function spread(values: readonly number[]): { mean: number; sd: number } | null {
  if (!values.length) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance) };
}

export interface LoopTrace {
  turnBegin(): void;
  turnEnd(busy: boolean): void;
  waitBegin(): void;
  waitEnd(reason: LoopWaitReason): void;
  /** The vsync nearest `time` (media clock), for the frame profile. */
  nearestVsync(time: number): number | null;
  dump(): { waits: LoopWait[]; turns: LoopTurn[]; presents: LoopPresent[]; vsyncs: number[] };
  dispose(): void;
}

/** The trace when `YORE_NATIVE_LOOP_TRACE=1`, else null. */
export function createLoopTrace(
  source: LoopTraceSource,
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = (line) => {
    console.log(line);
  },
): LoopTrace | null {
  if (env["YORE_NATIVE_LOOP_TRACE"] !== "1") return null;
  const out = env["YORE_NATIVE_LOOP_TRACE_OUT"];
  const waits: LoopWait[] = [];
  const turns: LoopTurn[] = [];
  const presents: LoopPresent[] = [];
  const vsyncs: number[] = [];
  // The first read starts the passive link.
  source.vsyncs(1);
  let turnAt = 0;
  let waitAt = 0;
  // What the next summary line covers.
  let windowAt = source.mediaNow();
  let lastStats: Readonly<Record<string, number>> | null = null;
  let current: { waits: LoopWait[]; turns: LoopTurn[]; presents: LoopPresent[] } = {
    waits: [],
    turns: [],
    presents: [],
  };
  const keep = <T>(list: T[], recent: T[], item: T) => {
    list.push(item);
    recent.push(item);
    if (list.length > LOOP_TRACE_KEPT) list.splice(0, list.length - LOOP_TRACE_KEPT);
  };
  const readDisplay = () => {
    mergeVsyncs(
      vsyncs,
      source.vsyncs(64).map((each) => each.vsync),
    );
    for (const present of source.presents()) {
      const before = vsyncBefore(vsyncs, present.committed);
      keep(presents, current.presents, {
        committed: present.committed,
        shown: present.shown,
        vsync: present.shown ? nearestVsync(vsyncs, present.shown) : null,
        commitPhase: before === null ? null : present.committed - before,
      });
    }
  };
  const summarize = (now: number) => {
    const { waits: newWaits, turns: newTurns, presents: newPresents } = current;
    const reasons: Partial<Record<LoopWaitReason, number>> = {};
    let asleep = 0;
    for (const wait of newWaits) {
      reasons[wait.reason] = (reasons[wait.reason] ?? 0) + 1;
      asleep += wait.asleep;
    }
    const turnMs = spread(newTurns.map((turn) => turn.wall));
    const maxTurn = newTurns.reduce((max, turn) => Math.max(max, turn.wall), 0);
    const commit = spread(
      newPresents.flatMap((present) => (present.commitPhase === null ? [] : [present.commitPhase])),
    );
    const offset = spread(
      newPresents.flatMap((present) =>
        present.vsync === null || !present.shown ? [] : [present.shown - present.vsync],
      ),
    );
    const latency = spread(
      newPresents.flatMap((present) => (present.shown ? [present.shown - present.committed] : [])),
    );
    const fixed = (value: number | undefined) => (value === undefined ? "-" : value.toFixed(2));
    const stats = source.loopStats?.() ?? null;
    let native = "";
    if (stats) {
      const delta: Record<string, number> = {};
      for (const [key, value] of Object.entries(stats))
        delta[key] = Math.round((value - (lastStats?.[key] ?? 0)) * 10) / 10;
      native = ` native=${JSON.stringify(delta)}`;
      lastStats = stats;
    }
    log(
      `[native-loop] ${((now - windowAt) / 1000).toFixed(2)}s turns=${String(newTurns.length)}` +
        ` busy=${String(newTurns.filter((turn) => turn.busy).length)}` +
        ` turnMs=${fixed(turnMs?.mean)}/${maxTurn.toFixed(2)}` +
        ` waits=${JSON.stringify(reasons)} asleepMs=${asleep.toFixed(1)}` +
        ` presents=${String(newPresents.length)} commitPhase=${fixed(commit?.mean)}±${fixed(commit?.sd)}` +
        ` shownOffset=${fixed(offset?.mean)}±${fixed(offset?.sd)} latency=${fixed(latency?.mean)}` +
        native,
    );
    windowAt = now;
    current = { waits: [], turns: [], presents: [] };
  };
  const dump = () => ({
    waits: [...waits],
    turns: [...turns],
    presents: [...presents],
    vsyncs: [...vsyncs],
  });
  const global = globalThis as { yoreNativeLoop?: unknown };
  global.yoreNativeLoop = { dump };
  const write = () => {
    if (out) writeFileSync(out, JSON.stringify(dump()));
  };
  if (out) process.on("exit", write);
  return {
    turnBegin() {
      turnAt = source.mediaNow();
    },
    turnEnd(busy) {
      const now = source.mediaNow();
      readDisplay();
      const before = vsyncBefore(vsyncs, turnAt);
      keep(turns, current.turns, {
        at: turnAt,
        wall: now - turnAt,
        busy,
        phase: before === null ? null : turnAt - before,
      });
      if (now - windowAt >= 1000) summarize(now);
    },
    waitBegin() {
      waitAt = source.mediaNow();
    },
    waitEnd(reason) {
      keep(waits, current.waits, { at: waitAt, asleep: source.mediaNow() - waitAt, reason });
    },
    nearestVsync: (time) => nearestVsync(vsyncs, time),
    dump,
    dispose() {
      if (out) {
        process.off("exit", write);
        write();
      }
      if (global.yoreNativeLoop) delete global.yoreNativeLoop;
    },
  };
}
