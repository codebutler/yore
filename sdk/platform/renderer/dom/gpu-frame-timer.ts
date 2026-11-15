import { requiredValue as checkedInvariant } from "../../required-value.ts";
// GPU time of a browser Skia desktop frame (GPU-drag-idle Task 1), from a
// WebGL2 TIME_ELAPSED query (`EXT_disjoint_timer_query_webgl2`) around the
// frame's GL work: begun at acquire, ended right after the surface flush.
//
// What a result includes: the GPU time of every GL command the page's
// CanvasKit context issued between the two, as the GPU process's ANGLE backend
// measures it. On ANGLE Metal (measured 2026-11-04, M1 Pro) that is busy time:
// a 20 ms CPU spin inside a query with one draw read 1.4 ms, 50 draws 38-54
// ms. What it excludes: the 2D copy `present()` makes of the WebGL backing into
// the visible canvas, Chrome's compositor (Viz) drawing and swapping the page,
// and any other context's work.
//
// Results arrive frames later (a WebGL query is never available in the task
// that ended it), so pending queries are polled in order at the next begin
// and once more shortly after the last end. A true GPU_DISJOINT_EXT discards
// every result in flight, as the extension requires.
//
// Behind `localStorage["yore.skia.gpuTimerDebug"]="1"` (canvas-presentation.ts):
// `yoreSkiaGpuTimer.dump()` reports the counts and the last results, and
// `[skia-gpu-timer]` lines log each disjoint event and skipped frame.

export interface GpuTimerGl {
  createQuery(): WebGLQuery | null;
  deleteQuery(query: WebGLQuery | null): void;
  beginQuery(target: number, query: WebGLQuery): void;
  endQuery(target: number): void;
  getQueryParameter(query: WebGLQuery, pname: number): unknown;
  getParameter(pname: number): unknown;
  readonly QUERY_RESULT: number;
  readonly QUERY_RESULT_AVAILABLE: number;
}
export interface GpuTimerExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/** Queries in flight at once; a frame begun past this is not timed. */
const MAX_PENDING = 8;

export class GpuFrameTimer {
  readonly #pending: { key: number; query: WebGLQuery; keep: boolean }[] = [];
  readonly #free: WebGLQuery[] = [];
  #active: { key: number; query: WebGLQuery; keep: boolean } | null = null;
  readonly #recent: { key: number; ms: number }[] = [];
  readonly counts = { timed: 0, delivered: 0, disjoint: 0, skipped: 0, dropped: 0 };
  #disposed = false;
  constructor(
    private readonly gl: GpuTimerGl,
    private readonly ext: GpuTimerExtension,
    private readonly deliver: (key: number, ms: number) => void,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** Starts timing the frame identified by `key`. */
  begin(key: number): void {
    if (this.#disposed) return;
    this.collect();
    if (this.#active) this.end(false);
    if (this.#pending.length >= MAX_PENDING) {
      this.counts.skipped++;
      this.log(
        `[skia-gpu-timer] skipped frame ${String(key)}: ${String(this.#pending.length)} queries pending`,
      );
      return;
    }
    const query = this.#free.pop() ?? this.gl.createQuery();
    if (!query) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.#active = { key, query, keep: true };
  }

  /** Ends the frame begun last. `keep: false` (a frame released unpresented)
   * still ends the query, but its result is dropped. */
  end(keep = true): void {
    const active = this.#active;
    if (!active) return;
    this.#active = null;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    active.keep = keep;
    this.#pending.push(active);
    this.counts.timed++;
  }

  /** True while queries wait for their results. */
  get waiting(): boolean {
    return this.#pending.length > 0;
  }

  /** Delivers every result that is available, oldest first. */
  collect(): void {
    if (this.#disposed || !this.#pending.length) return;
    if (this.gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      this.counts.disjoint++;
      this.log(`[skia-gpu-timer] disjoint: dropped ${String(this.#pending.length)} results`);
      for (const entry of this.#pending.splice(0)) {
        this.counts.dropped++;
        this.#free.push(entry.query);
      }
      return;
    }
    while (this.#pending.length) {
      const entry = checkedInvariant(this.#pending[0], "required this.#pending[0]");
      if (!this.gl.getQueryParameter(entry.query, this.gl.QUERY_RESULT_AVAILABLE)) break;
      this.#pending.shift();
      const ns = Number(this.gl.getQueryParameter(entry.query, this.gl.QUERY_RESULT));
      this.#free.push(entry.query);
      if (!entry.keep) {
        this.counts.dropped++;
        continue;
      }
      const ms = ns / 1e6;
      this.counts.delivered++;
      if (this.#recent.length >= 64) this.#recent.shift();
      this.#recent.push({ key: entry.key, ms });
      this.deliver(entry.key, ms);
    }
  }

  dump() {
    return {
      ...this.counts,
      pending: this.#pending.length,
      recent: this.#recent.slice(),
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    if (this.#active) this.end(false);
    this.#disposed = true;
    for (const entry of this.#pending.splice(0)) this.gl.deleteQuery(entry.query);
    for (const query of this.#free.splice(0)) this.gl.deleteQuery(query);
  }
}
