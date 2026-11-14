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

function scheduleSlice(run: () => void): void {
  let fired = false;
  let frameId: number | undefined;
  let taskId: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    if (fired) return;
    fired = true;
    clearTimeout(timeout);
    if (taskId !== undefined) clearTimeout(taskId);
    if (frameId !== undefined && typeof cancelAnimationFrame === "function")
      cancelAnimationFrame(frameId);
    run();
  };
  const hasFrames = typeof requestAnimationFrame === "function";
  // Native/worker hosts without rAF still yield between slices, but do not
  // wait for a frame clock that does not exist. Browsers retain the stall cap.
  const timeout = setTimeout(fire, hasFrames ? 50 : 0);
  if (hasFrames)
    frameId = requestAnimationFrame(() => {
      frameId = undefined;
      if (fired) return;
      // Keep the slice frame-paced, but yield the rendering opportunity before
      // starting it. Even work after our draw in rAF delays the browser's commit.
      taskId = setTimeout(fire, 0);
    });
}

export class SkiaMaskJobs {
  readonly #jobs: Job[] = [];
  #scheduled = false;
  #slices: Slice[] = [];
  #droppedSlices = 0;
  readonly #kinds = new Map<Kind, KindStats>();
  profiling = false;
  constructor(
    readonly maxJobs = 32,
    readonly budgetMs = 2,
    readonly now: () => number = () => performance.now(),
    readonly schedule: (run: () => void) => void = scheduleSlice,
  ) {
    if (!Number.isInteger(maxJobs) || maxJobs < 1 || !(budgetMs > 0) || !Number.isFinite(budgetMs))
      throw new Error("Invalid mask work budget");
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
