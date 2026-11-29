// Frame-clock watch — catches the page's own animation-frame clock stalling.
//
//   localStorage["yore.canvas.clockDebug"] = "1"   // then reload
//   yoreFrameClock.dump()                          // one table of every stall
//
// Why it exists: while measuring the html-in-canvas compositor, about one
// session in fifteen showed EVERYTHING paced by requestAnimationFrame running
// at one frame a second for a while (worst gap ≈ 1017 ms) — the signature of
// browser background throttling — with `visibilityState === "visible"` and the
// document focused. It never reproduced on demand, in headless Chromium only,
// and once predated the code then under suspicion. Display-paced worker
// surfaces follow this clock by design, so a stall here looks exactly like a
// slow app. This records each stall with the state needed to tell "the browser
// throttled the page" from "our main thread was busy": a busy thread shows up
// as a long task; a throttled page shows long gaps with no long task at all.

const FLAG = "yore.canvas.clockDebug";
/** A 60 Hz frame is 16.7 ms; anything past this is a stall worth recording. */
const STALL_MS = 250;
const KEEP = 200;
const KEEP_FRAMES = 1000;

interface Stall {
  /** The gap ran from `from` to `at` on the performance clock. */
  readonly from: number;
  readonly at: number;
  readonly gapMs: number;
  readonly visibility: string;
  readonly focused: boolean;
  /** Longest main-thread task overlapping the gap. Filled in AFTER the stall is
   *  recorded: the browser reports a long task only once it has finished. */
  longTaskMs: number;
}

export function frameClockDebugEnabled(): boolean {
  try {
    return localStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

let installed = false;

/** Start watching. No-op unless the flag is set; safe to call repeatedly. */
export function installFrameClockDebug(): void {
  if (installed || !frameClockDebugEnabled()) return;
  installed = true;
  const stalls: Stall[] = [];
  const frames: number[] = [];
  // A long task's report can land before OR after the frame that notices the
  // gap, so match in both directions: keep recent tasks for stalls recorded
  // later, and patch stalls already recorded.
  const tasks: { start: number; end: number; ms: number }[] = [];
  const overlap = (stall: Stall, task: { start: number; end: number; ms: number }) => {
    if (task.start < stall.at && task.end > stall.from) {
      stall.longTaskMs = Math.max(stall.longTaskMs, task.ms);
    }
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const task = {
          start: entry.startTime,
          end: entry.startTime + entry.duration,
          ms: Math.round(entry.duration),
        };
        tasks.push(task);
        if (tasks.length > KEEP) tasks.shift();
        for (const stall of stalls) overlap(stall, task);
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // No long-task reporting here; gaps are still recorded, just unattributed.
  }
  let previous = performance.now();
  const tick = (now: number) => {
    const gapMs = now - previous;
    previous = now;
    frames.push(now);
    if (frames.length > KEEP_FRAMES) frames.shift();
    if (gapMs >= STALL_MS) {
      const stall: Stall = {
        from: Math.round(now - gapMs),
        at: Math.round(now),
        gapMs: Math.round(gapMs),
        visibility: document.visibilityState,
        focused: document.hasFocus(),
        longTaskMs: 0,
      };
      for (const task of tasks) overlap(stall, task);
      stalls.push(stall);
      if (stalls.length > KEEP) stalls.shift();
      // Log a beat later, once any overlapping long task has been reported.
      // longTask≈gap: our main thread was busy. longTask=0: the page was
      // throttled with nothing running — the case this exists to catch.
      setTimeout(() => {
        console.warn(
          `[canvas-clock] frame gap ${String(stall.gapMs)}ms visibility=${stall.visibility} ` +
            `focused=${String(stall.focused)} longestTask=${String(stall.longTaskMs)}ms`,
        );
      }, 200);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  (
    globalThis as {
      yoreFrameClock?: { dump(): void; stalls: readonly Stall[]; frames: readonly number[] };
    }
  ).yoreFrameClock = {
    stalls,
    frames,
    dump: () => {
      console.table(stalls);
    },
  };
  console.info(`[canvas-clock] watching for frame gaps over ${String(STALL_MS)}ms`);
}
