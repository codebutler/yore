// A trace of the runtime's own timers, counted by where they were made: what
// wakes an idle desktop. Each `setTimeout`/`setInterval` remembers the stack
// that created it; each time one fires, its stack's count goes up. Once a
// window (a second by default) the counts are logged, busiest first, as
// `[timer-trace]`. Installed only under a debug flag (the iOS host's
// `YORE_TIMER_DEBUG=1`, see shell/platforms/ios-app/presentation.ts): it
// replaces the global timer functions for as long as it is installed.
//
// Pure and headless: the globals, the clock and the log are injected, so the
// test drives it with fakes.

/** The timer functions the trace wraps (the runtime's own, normally). */
export interface TimerGlobals {
  setTimeout: (callback: (...args: never[]) => void, ms?: number, ...args: unknown[]) => unknown;
  setInterval: (callback: (...args: never[]) => void, ms?: number, ...args: unknown[]) => unknown;
}

export interface TimerTraceOptions {
  readonly globals: TimerGlobals;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** How long one window of counts is, ms (default 1000). */
  readonly windowMs?: number;
  /** Stack frames kept per timer (default 4). */
  readonly frames?: number;
  /** The stack where a timer is made (default `new Error().stack`). */
  readonly stack?: () => string;
}

/** One line of a window's counts. */
export interface TimerTraceEntry {
  readonly kind: "timeout" | "interval";
  readonly ms: number;
  readonly fires: number;
  readonly at: string;
}

/** The frames that say where a timer came from, without the trace's own. */
export function timerSite(stack: string, frames: number): string {
  return stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at ") || /\S+@\S+/.test(line))
    .filter((line) => !line.includes("timer-trace"))
    .slice(0, frames)
    .map((line) => line.replace(/^at\s+/, ""))
    .join(" < ");
}

/** Wraps the global timers until the returned uninstall. */
export function installTimerTrace(options: TimerTraceOptions): {
  uninstall(): void;
  /** Logs the current window now (also what each window's end does). */
  flush(): TimerTraceEntry[];
} {
  const { globals, now, log } = options;
  const windowMs = options.windowMs ?? 1000;
  const frames = options.frames ?? 4;
  const stackOf = options.stack ?? (() => new Error().stack ?? "");
  const originalTimeout = globals.setTimeout;
  const originalInterval = globals.setInterval;
  const counts = new Map<string, { kind: TimerTraceEntry["kind"]; ms: number; fires: number }>();
  let since = now();

  const flush = (): TimerTraceEntry[] => {
    const at = now();
    const entries = [...counts.entries()]
      .map(([site, entry]) => ({ kind: entry.kind, ms: entry.ms, fires: entry.fires, at: site }))
      .sort((a, b) => b.fires - a.fires);
    log(
      `[timer-trace] ${JSON.stringify({ ms: Math.round(at - since), fires: entries.reduce((n, e) => n + e.fires, 0), timers: entries })}`,
    );
    counts.clear();
    since = at;
    return entries;
  };

  const wrap = (
    kind: TimerTraceEntry["kind"],
    original: TimerGlobals["setTimeout"],
  ): TimerGlobals["setTimeout"] =>
    function traced(this: unknown, callback, ms, ...args) {
      const delay = typeof ms === "number" ? ms : 0;
      const site = `${kind}:${String(delay)} ${timerSite(stackOf(), frames)}`;
      if (typeof callback !== "function") return original.call(this, callback, ms, ...args);
      const fire = function (this: unknown, ...fireArgs: never[]) {
        const entry = counts.get(site) ?? { kind, ms: delay, fires: 0 };
        entry.fires++;
        counts.set(site, entry);
        if (now() - since >= windowMs) flush();
        callback.apply(this, fireArgs);
      };
      return original.call(this, fire, ms, ...args);
    };

  globals.setTimeout = wrap("timeout", originalTimeout);
  globals.setInterval = wrap("interval", originalInterval);
  return {
    uninstall() {
      globals.setTimeout = originalTimeout;
      globals.setInterval = originalInterval;
    },
    flush,
  };
}
