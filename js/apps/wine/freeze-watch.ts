// freeze-watch.ts — objective, hardware-independent freeze detection (#859).
// DOM-free leaf (timers + performance + a structural localStorage read).
//
// WHY THIS EXISTS. Every wrong turn on #859 came from having no falsifiable
// definition of "frozen". Stalls got explained away ("that's the sandbox's
// software-GL floor") because nothing measured the thing the user actually
// experiences. This does, in one number: HOW LONG WAS THE MAIN THREAD
// UNAVAILABLE. A 100ms heartbeat that comes back 4s late means the desktop was
// dead for 4s, on any GPU, in any browser, with no interpretation required.
//
// The second number is the one that assigns blame. A guest SAB round is a
// blocking Atomics.wait on the emulator's ONLY thread, so at any instant the
// turn word says whether the guest is parked waiting for the host. Sampling it
// either side of a stall — plus whether the servicer's round counters advanced
// across it — resolves the question every earlier theory guessed at:
//
//   turn held before + counters flat   → the guest waited on US the whole time.
//                                        HOST fault; go read what the main
//                                        thread was doing.
//   turn free + counters flat          → the guest never asked. It is stuck
//                                        INSIDE the VM (guest code, or the
//                                        emulator's own scheduling).
//   counters advanced                  → the servicer ran throughout: we were
//                                        busy DOING guest work, not stalled
//                                        waiting. Look at dispatch cost.
//
// No CODE OF OURS can run during a stall — the main thread is what's stalled —
// so the classification above is deliberately built from before/after samples
// only. Anything claiming to observe the inside of a main-thread stall from the
// main thread is lying.
//
// The one thing that CAN see inside it is the browser's own JS self-profiler,
// which samples the thread from outside it. That answers the follow-up question
// the verdict raises: when a stall is host-not-servicing, was the thread inside
// OUR JavaScript (fixable by us, and the profile names the function) or inside
// the browser's native code with no JS on the stack at all (a synchronous IPC,
// raster, compositing — where reading our own source will never explain it)?
// It needs `Document-Policy: js-profiling`, which dev-server.py sends.
//
// Usage (page driver, behind the flag):
//   const stop = startFreezeWatch({ turnHeld, counters });
// Read it back from the console at any time:
//   yoreFreezeWatch.dump()      → console.table-ish text
//   yoreFreezeWatch.records()   → the raw ring buffer
//
// Flag: localStorage["yore.wine.freezeWatch"] = "1". Kept OFF by default
// because a 100ms interval is not free, and ON is only useful when someone is
// hunting a stall.

export interface FreezeCounters {
  writes: number;
  reads: number;
  polls: number;
}

export interface FreezeProbe {
  /**
   * True when the guest has posted a SAB round and is blocked in Atomics.wait
   * waiting for the host to service it (turn word == TURN_SERVICER).
   */
  turnHeld(): boolean;
  /** Servicer round counters — monotonic; deltas mean guest progress. */
  counters(): FreezeCounters;
}

export type FreezeVerdict =
  | "host-not-servicing"
  | "host-busy-servicing"
  | "guest-stuck"
  | "indeterminate";

export interface FreezeRecord {
  /** Wall-clock ms (Date.now) when the stall ENDED. */
  at: number;
  /** How long the main thread failed to run the heartbeat, in ms. */
  stallMs: number;
  /** Was the guest parked on a round at the last sample before the stall? */
  turnHeldBefore: boolean;
  /** Is it parked now, after? */
  turnHeldAfter: boolean;
  /** Servicer round counter deltas across the stall. */
  delta: FreezeCounters;
  verdict: FreezeVerdict;
  /**
   * What the main thread was actually doing, from the JS self-profiler (only
   * when the browser exposes it and the page is served `Document-Policy:
   * js-profiling`). `jsSamples` counts samples that had a JS stack; `nativeSamples`
   * counts samples that had NONE — time inside the browser's own C++ (a
   * synchronous IPC, raster, GC of a kind not attributed to JS). A long stall
   * with `jsSamples: 0` is the strongest possible evidence that no amount of
   * reading our own JS will explain it.
   */
  profile?: {
    jsSamples: number;
    nativeSamples: number;
    /** Heaviest leaf frames during the stall: [name, sampleCount][]. */
    top: [string, number][];
  };
}

/** Minimal structural shape of the JS Self-Profiling API (not in lib.dom). */
interface ProfilerTrace {
  frames: { name: string }[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { timestamp: number; stackId?: number }[];
}
interface ProfilerLike {
  stop(): Promise<ProfilerTrace>;
  addEventListener?(type: string, fn: () => void): void;
}
type ProfilerCtor = new (opts: { sampleInterval: number; maxBufferSize: number }) => ProfilerLike;

const RING = 256;

function flagOn(): boolean {
  try {
    const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } })
      .localStorage;
    return ls?.getItem("yore.wine.freezeWatch") === "1";
  } catch {
    return false;
  }
}

function classify(turnHeldBefore: boolean, delta: FreezeCounters, stallMs: number): FreezeVerdict {
  const progressed = delta.writes > 0 || delta.reads > 0 || delta.polls > 0;
  // Rounds completed across the stall: the servicer was running, so the main
  // thread was OCCUPIED, not idle-blocked. Guest work is the suspect.
  if (progressed) {
    // A handful of rounds across a multi-second stall is not "servicing" — it
    // is one round that happened to complete at the edges. Require a rate that
    // could only come from actually working.
    const perSec = ((delta.writes + delta.reads + delta.polls) * 1000) / Math.max(stallMs, 1);
    return perSec >= 2 ? "host-busy-servicing" : "host-not-servicing";
  }
  if (turnHeldBefore) return "host-not-servicing";
  return "guest-stuck";
}

/**
 * Start the heartbeat. Returns a stop function. Safe to call when the flag is
 * off — it no-ops and returns a no-op stopper, so callers need no branch.
 */
export function startFreezeWatch(
  probe: FreezeProbe,
  opts?: { thresholdMs?: number; tickMs?: number; force?: boolean },
): () => void {
  if (!opts?.force && !flagOn()) return () => {};

  const tickMs = opts?.tickMs ?? 100;
  // 400ms is about where a stall stops reading as jank and starts reading as
  // "the machine is frozen". Below that we would drown in ordinary GC noise.
  const threshold = opts?.thresholdMs ?? 400;

  const records: FreezeRecord[] = [];
  let last = performance.now();
  let lastCounters = probe.counters();
  let lastTurnHeld = probe.turnHeld();
  let worst = 0;
  let total = 0;

  // ── self-profiler ────────────────────────────────────────────────────────
  // Nothing running ON the stalled main thread can observe the stall; the
  // sampler runs outside it, which is the whole point. One profiler runs
  // continuously and is harvested (then restarted) at each stall.
  const Ctor = (globalThis as { Profiler?: ProfilerCtor }).Profiler;
  let profiler: ProfilerLike | null = null;
  const startProfiler = (): void => {
    if (!Ctor) return;
    try {
      profiler = new Ctor({ sampleInterval: 10, maxBufferSize: 400000 });
    } catch {
      profiler = null; // needs Document-Policy: js-profiling
    }
  };
  startProfiler();
  if (Ctor && !profiler) {
    console.warn(
      "[bw-freeze] Profiler present but refused — is Document-Policy: js-profiling set?",
    );
  } else if (!Ctor) {
    console.warn("[bw-freeze] no JS self-profiler — stalls will be timed but not attributed");
  }

  function harvest(startTs: number, endTs: number, rec: FreezeRecord): void {
    const p = profiler;
    if (!p) return;
    profiler = null;
    void p
      .stop()
      .then((trace) => {
        let js = 0;
        let native = 0;
        const leaf = new Map<string, number>();
        for (const s of trace.samples) {
          if (s.timestamp < startTs || s.timestamp > endTs) continue;
          if (s.stackId === undefined) {
            native++;
            continue;
          }
          js++;
          const st = trace.stacks[s.stackId];
          const name = st ? (trace.frames[st.frameId]?.name ?? "(anon)") : "(anon)";
          leaf.set(name, (leaf.get(name) ?? 0) + 1);
        }
        const top = [...leaf].sort((a, b) => b[1] - a[1]).slice(0, 5);
        rec.profile = { jsSamples: js, nativeSamples: native, top };
        console.warn(
          `[bw-freeze]   attribution: js=${js} native=${native}` +
            (top.length
              ? ` top=${top.map(([n, c]) => `${n}×${c}`).join(", ")}`
              : " (no JS frames)"),
        );
      })
      .catch(() => {})
      .then(() => startProfiler());
  }

  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - last;
    const counters = probe.counters();
    const turnHeld = probe.turnHeld();

    if (gap > threshold + tickMs) {
      const stallMs = Math.round(gap - tickMs);
      const delta: FreezeCounters = {
        writes: counters.writes - lastCounters.writes,
        reads: counters.reads - lastCounters.reads,
        polls: counters.polls - lastCounters.polls,
      };
      const rec: FreezeRecord = {
        at: Date.now(),
        stallMs,
        turnHeldBefore: lastTurnHeld,
        turnHeldAfter: turnHeld,
        delta,
        verdict: classify(lastTurnHeld, delta, stallMs),
      };
      records.push(rec);
      if (records.length > RING) records.shift();
      worst = Math.max(worst, stallMs);
      total += stallMs;
      // One line per freeze, always — this is the signal, not debug chatter.
      console.warn(
        `[bw-freeze] ${stallMs}ms ${rec.verdict} ` +
          `turn=${rec.turnHeldBefore ? "held" : "free"}→${rec.turnHeldAfter ? "held" : "free"} ` +
          `rounds+${delta.writes}w/${delta.reads}r/${delta.polls}p`,
      );
      harvest(last, now, rec);
    }

    last = now;
    lastCounters = counters;
    lastTurnHeld = turnHeld;
  }, tickMs);

  const api = {
    records: () => records.slice(),
    stats: () => ({ count: records.length, worstMs: worst, totalMs: Math.round(total) }),
    dump(): string {
      const lines = [
        `freezes=${records.length} worst=${worst}ms total=${Math.round(total)}ms`,
        "  at(rel s) stall(ms)  verdict              turn      rounds(w/r/p)",
      ];
      const t0 = records.length ? records[0]!.at : 0;
      for (const r of records) {
        lines.push(
          `  ${((r.at - t0) / 1000).toFixed(1).padStart(8)} ${String(r.stallMs).padStart(9)}  ` +
            `${r.verdict.padEnd(20)} ${(r.turnHeldBefore ? "held" : "free").padEnd(4)}→${(r.turnHeldAfter ? "held" : "free").padEnd(4)} ` +
            `${r.delta.writes}/${r.delta.reads}/${r.delta.polls}`,
        );
      }
      const out = lines.join("\n");
      console.log(out);
      return out;
    },
  };
  (globalThis as { yoreFreezeWatch?: typeof api }).yoreFreezeWatch = api;
  console.log("[bw-freeze] watching (threshold %dms)", threshold);

  return () => {
    clearInterval(timer);
    if ((globalThis as { yoreFreezeWatch?: typeof api }).yoreFreezeWatch === api) {
      delete (globalThis as { yoreFreezeWatch?: typeof api }).yoreFreezeWatch;
    }
  };
}
