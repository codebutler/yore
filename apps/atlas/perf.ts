import { atIndex } from "./must.ts";
// Atlas's draw-performance recorder (Foundations task 1: measure before
// fixing). Every `draw()` of the map engine opens a span, marks the end of
// each phase, and closes it with the frame's size; the painter worker reports
// how long its paint took. Pure and headless: the clock is injected.
// `localStorage["yore.atlas.perfDebug"]="1"` (read by map-canvas.ts) turns on
// `[atlas-perf]` logging and the `yoreAtlasPerf.dump()` global.

export type DrawTrigger =
  | "pan"
  | "zoom"
  | "tile"
  | "overlay"
  | "route"
  | "resize"
  | "theme"
  | "other";
export type DrawPhase = "tiles" | "project" | "steps" | "post";

export interface DrawRecord {
  readonly trigger: DrawTrigger;
  /** Start time on the injected clock (ms). */
  readonly at: number;
  readonly tiles: number;
  readonly project: number;
  readonly steps: number;
  readonly post: number;
  /** Main-thread time of the whole draw: start to the last mark. */
  readonly mainMs: number;
  readonly vertices: number;
  readonly bytes: number;
  /** Why a full build ran (draw-queue.ts rebuildReason); absent for an offset reuse. */
  readonly reason?: string;
}

export interface PerfSummary {
  readonly draws: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly longestMain: number;
  readonly paintP95: number;
  readonly byTrigger: Record<string, number>;
}

export interface DrawSpan {
  /** Close the phase that just finished (time since the previous mark). */
  mark(phase: DrawPhase): void;
  end(extra: { vertices: number; bytes: number; reason?: string }): void;
}

export interface PerfRecorder {
  begin(trigger: DrawTrigger): DrawSpan;
  /** The worker's paint time for a frame (ms). */
  paint(ms: number): void;
  summary(): PerfSummary;
  records(): readonly DrawRecord[];
}

const CAPACITY = 500;

function percentile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return 0;
  return atIndex(sorted, Math.max(0, Math.ceil(q * sorted.length) - 1));
}

/** Make a recorder over `now` (ms). Keeps the newest 500 draws and paints. */
export function createPerfRecorder(now: () => number): PerfRecorder {
  const recs: DrawRecord[] = [];
  const paints: number[] = [];
  const push = <T>(list: T[], v: T) => {
    list.push(v);
    if (list.length > CAPACITY) list.shift();
  };
  return {
    begin(trigger) {
      const start = now();
      let last = start;
      const t = { tiles: 0, project: 0, steps: 0, post: 0 };
      return {
        mark(phase) {
          const at = now();
          t[phase] += at - last;
          last = at;
        },
        end(extra) {
          // The last mark is the end of the draw; only read the clock when
          // nothing was marked.
          if (last === start) last = now();
          push(recs, { trigger, at: start, ...t, mainMs: last - start, ...extra });
        },
      };
    },
    paint(ms) {
      push(paints, ms);
    },
    summary() {
      const main = recs.map((r) => r.mainMs).sort((a, b) => a - b);
      const byTrigger: Record<string, number> = {};
      for (const r of recs) byTrigger[r.trigger] = (byTrigger[r.trigger] ?? 0) + 1;
      return {
        draws: recs.length,
        p50: percentile(main, 0.5),
        p95: percentile(main, 0.95),
        max: main.length ? atIndex(main, main.length - 1) : 0,
        longestMain: main.length ? atIndex(main, main.length - 1) : 0,
        paintP95: percentile(
          [...paints].sort((a, b) => a - b),
          0.95,
        ),
        byTrigger,
      };
    },
    records: () => recs,
  };
}
