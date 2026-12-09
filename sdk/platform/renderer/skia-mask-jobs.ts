/** Small main-thread slices for mask request starts, recording and atlas fills. Async completion
 * is separate from synchronous slice time; a single job cannot be preempted. */
type Kind = "read" | "source" | "atlas" | "restore";
type Job = {
  kind: Kind;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  queuedAt?: number;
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
  enqueue<T>(run: () => Promise<T>, kind: Kind, priority = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        run,
        kind,
        resolve: (value) => {
          resolve(value as T);
        },
        reject,
        queuedAt: this.profiling ? this.now() : undefined,
      };
      if (priority) this.#jobs.unshift(job);
      else this.#jobs.push(job);
      this.#request();
    });
  }
  #request(): void {
    if (this.#scheduled || !this.#jobs.length) return;
    this.#scheduled = true;
    this.schedule(() => {
      this.#drain();
    });
  }
  #drain(): void {
    const start = this.now();
    let built = 0,
      maxJobMs = 0;
    while (
      this.#jobs.length &&
      built < this.maxJobs &&
      (built === 0 || this.now() - start < this.budgetMs)
    ) {
      const job = this.#jobs.shift();
      if (!job) throw new Error("Mask job queue lost its waiting operation");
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
    this.#scheduled = false;
    this.#request();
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
