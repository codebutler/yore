/** Small main-thread slices for mask request starts, recording and atlas fills. Async completion
 * is separate from synchronous slice time; a single job cannot be preempted. */
import { noteTurn } from "../turn-watch.ts";

type Kind = "read" | "source" | "atlas" | "restore";
type Job = {
  kind: Kind;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  queuedAt?: number;
  key?: string;
};
type KindStats = {
  started: number;
  completed: number;
  failed: number;
  waitMs: number;
  maxWaitMs: number;
  synchronousMs: number;
  completionMs: number;
};
type Slice = {
  start: number;
  duration: number;
  jobs: number;
  remaining: number;
  maxJobMs: number;
  stoppedBy: "empty" | "count" | "time";
};

let hostSchedule: ((run: () => void) => void) | null = null;

/** The browser supplies its frame-paced scheduler; native hosts yield with a timer. */
export function bindMaskJobScheduler(schedule: (run: () => void) => void): () => void {
  if (hostSchedule) throw new Error("Mask job scheduler is already bound");
  hostSchedule = schedule;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (hostSchedule === schedule) hostSchedule = null;
  };
}

function scheduleSlice(run: () => void): void {
  if (hostSchedule) hostSchedule(run);
  else setTimeout(run, 0);
}

export class SkiaMaskJobs {
  readonly #jobs: Job[] = [];
  #scheduled = false;
  #slices: Slice[] = [];
  #droppedSlices = 0;
  readonly #kinds = new Map<Kind, KindStats>();
  readonly #work = { slices: 0, jobs: 0, ms: 0 };
  // Time spent on jobs run at once (`soon`) since the last slice began.
  #inlineMs = 0;
  // Jobs at the front that `promote` put there since the last slice.
  #promoted = 0;
  // Per key, how many jobs past the promoted front carry it: `promote` is
  // called for every draw of a pending icon, so a key with nothing left to
  // move (absent, or promoted already this slice) costs a map read, and a
  // scan stops at its last match.
  readonly #waiting = new Map<string, number>();
  profiling = false;
  constructor(
    // The time budget bounds a slice. The count only stops a runaway of
    // free jobs: a slice of 32 (one a frame on a native host) held a
    // scrolling grid to 16 icons a frame while each took 0.02 ms, so icons
    // came 3–6 frames after their tiles and some showed blank.
    readonly maxJobs = 256,
    readonly budgetMs = 2,
    readonly now: () => number = () => performance.now(),
    readonly schedule: (run: () => void) => void = scheduleSlice,
  ) {
    if (!Number.isInteger(maxJobs) || maxJobs < 1 || !(budgetMs > 0) || !Number.isFinite(budgetMs))
      throw new Error("Invalid mask work budget");
  }
  /** Jobs waiting for a slice. */
  get queued(): number {
    return this.#jobs.length;
  }
  enqueue<T>(run: () => Promise<T>, kind: Kind, priority = false, key?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        run,
        kind,
        key,
        resolve: (value) => {
          resolve(value as T);
        },
        reject,
        queuedAt: this.profiling ? this.now() : undefined,
      };
      if (priority) {
        this.#jobs.unshift(job);
        if (this.#promoted) this.#promoted++;
        else this.#wait(key, 1);
      } else {
        this.#jobs.push(job);
        this.#wait(key, 1);
      }
      this.#request();
    });
  }
  /** Runs a job at once while the jobs run this way since the last slice
   *  have taken less than the slice budget, and queues it otherwise: the
   *  next step of work already under way (an icon whose bytes have arrived)
   *  need not wait a turn for the next slice. */
  soon<T>(run: () => Promise<T>, kind: Kind, key?: string): Promise<T> {
    if (this.#inlineMs >= this.budgetMs) return this.enqueue(run, kind, false, key);
    const start = this.now();
    try {
      return run();
    } finally {
      const elapsed = this.now() - start;
      this.#inlineMs += elapsed;
      this.#work.jobs++;
      this.#work.ms += elapsed;
    }
  }
  /** Moves the waiting jobs enqueued with `key` to the front, behind the
   *  jobs promoted since the last slice: work for something already on
   *  screen goes before prefetch, in the order it was drawn. */
  promote(key: string): void {
    let left = this.#waiting.get(key) ?? 0;
    if (!left) return;
    this.#waiting.delete(key);
    let at = this.#promoted;
    for (let i = at; left > 0 && i < this.#jobs.length; i++) {
      const job = this.#jobs[i];
      if (job?.key !== key) continue;
      if (i !== at) {
        this.#jobs.splice(i, 1);
        this.#jobs.splice(at, 0, job);
      }
      at++;
      left--;
    }
    this.#promoted = at;
  }
  #wait(key: string | undefined, delta: number): void {
    if (key === undefined) return;
    const count = (this.#waiting.get(key) ?? 0) + delta;
    if (count > 0) this.#waiting.set(key, count);
    else this.#waiting.delete(key);
  }
  #request(): void {
    if (this.#scheduled || !this.#jobs.length) return;
    this.#scheduled = true;
    this.schedule(() => {
      this.#drain();
    });
  }
  #drain(): void {
    this.#run(this.budgetMs);
    this.#scheduled = false;
    this.#request();
  }
  /** Runs waiting jobs at once, front first, for up to `ms`: work lent a
   *  budget outside any frame (a window held back from its first frame
   *  starts the loads it is waiting for) need not wait for the next slice. */
  runNow(ms: number): void {
    if (ms > 0 && this.#jobs.length) this.#run(ms);
  }
  #run(budgetMs: number): void {
    const start = this.now();
    this.#inlineMs = 0;
    // The front promoted since the last slice waits like any job again.
    for (let i = 0; i < this.#promoted; i++) this.#wait(this.#jobs[i]?.key, 1);
    this.#promoted = 0;
    let built = 0,
      maxJobMs = 0;
    while (
      this.#jobs.length &&
      built < this.maxJobs &&
      (built === 0 || this.now() - start < budgetMs)
    ) {
      const job = this.#jobs.shift();
      if (!job) throw new Error("Mask job queue lost its waiting operation");
      this.#wait(job.key, -1);
      const jobStart = this.profiling ? this.now() : 0;
      let stats: KindStats | undefined;
      if (this.profiling) {
        stats = this.#kind(job.kind);
        stats.started++;
        const wait = job.queuedAt === undefined ? 0 : jobStart - job.queuedAt;
        stats.waitMs += wait;
        stats.maxWaitMs = Math.max(stats.maxWaitMs, wait);
      }
      const failed = (error: unknown) => {
        if (stats) {
          stats.failed++;
          stats.completionMs += this.now() - jobStart;
        }
        job.reject(error);
      };
      try {
        void job.run().then((value) => {
          if (stats) {
            stats.completed++;
            stats.completionMs += this.now() - jobStart;
          }
          job.resolve(value);
        }, failed);
      } catch (error) {
        failed(error);
      }
      if (stats) {
        const elapsed = this.now() - jobStart;
        stats.synchronousMs += elapsed;
        maxJobMs = Math.max(maxJobMs, elapsed);
      }
      built++;
    }
    this.#work.slices++;
    this.#work.jobs += built;
    this.#work.ms += this.now() - start;
    noteTurn("mask.slice");
    noteTurn("mask.slice.jobs", built);
    noteTurn("mask.slice.ms", this.now() - start);
    if (this.profiling) {
      if (this.#slices.length === 256) {
        this.#slices.shift();
        this.#droppedSlices++;
      }
      this.#slices.push({
        start,
        duration: this.now() - start,
        jobs: built,
        remaining: this.#jobs.length,
        maxJobMs,
        stoppedBy: !this.#jobs.length ? "empty" : built === this.maxJobs ? "count" : "time",
      });
    }
  }
  /** Slices, jobs and slice milliseconds since the last call, reset. */
  takeWork(): { slices: number; jobs: number; ms: number } {
    const work = { ...this.#work };
    this.#work.slices = this.#work.jobs = this.#work.ms = 0;
    return work;
  }
  #kind(kind: Kind) {
    let stats = this.#kinds.get(kind);
    if (!stats) {
      stats = {
        started: 0,
        completed: 0,
        failed: 0,
        waitMs: 0,
        maxWaitMs: 0,
        synchronousMs: 0,
        completionMs: 0,
      };
      this.#kinds.set(kind, stats);
    }
    return stats;
  }
  resetDiagnostics(): void {
    this.#slices = [];
    this.#droppedSlices = 0;
    this.#kinds.clear();
  }
  snapshot() {
    return {
      scope: "this realm's shared mask queue",
      maxJobs: this.maxJobs,
      budgetMs: this.budgetMs,
      queued: this.#jobs.length,
      droppedSlices: this.#droppedSlices,
      kinds: Object.fromEntries([...this.#kinds].map(([kind, stats]) => [kind, { ...stats }])),
      slices: this.#slices.map((slice) => ({ ...slice })),
    };
  }
}
