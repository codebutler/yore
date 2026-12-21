// Native window-host frame profile — where a standalone app's pump spends
// its time, per pump, phase by phase.
//
//   YORE_NATIVE_FRAME_PROFILE=1                 (the macOS app root binds it:
//                                                bindFrameProfileSwitch; or
//                                                localStorage
//                                                "yore.native.frameProfile"="1")
//   YORE_NATIVE_FRAME_PROFILE_OUT=/path.json    written when the app ends
//                                                (by the macOS app shell)
//   globalThis.yoreNativeFrames.dump()          the samples so far (the
//                                                newest NATIVE_FRAME_SAMPLES_KEPT)
//
// Why it exists: the Skia renderer's own frame profile (skia-performance.ts)
// covers `drawSurface` only. A standalone app's pump also dispatches input
// (a wheel runs the app's scroll handler, which builds and disposes tiles),
// flushes the window's reactive state and its layout, draws into the Metal
// frame and presents it. Each phase records wall time
// and process CPU time (`process.cpuUsage`, every thread of the process), so
// time blocked in native code (wall well above CPU) is told from compute.
// The renderer's inner phases (observe/compose/patch/submit) and damage are
// folded into the pump that drew them.

import { readLocalStorage } from "../../storage.ts";
import {
  installSkiaPerformance,
  skiaFrameProfiler,
  type SkiaFrameSample,
} from "../../renderer/skia-performance.ts";
import { skiaFlushTotals } from "../../renderer/skia-flush-debug.ts";
import { enableTurnWatch, takeTurnWatch } from "../../turn-watch.ts";

export type NativeFramePhase =
  | "events"
  | "size"
  | "winFlush"
  | "treeFlush"
  | "settle"
  | "accessibility"
  | "textInput"
  | "acquire"
  | "drawSurface"
  | "present"
  | "popups"
  | "appPoll"
  | "drive"
  | "scheduler"
  | "menuBar";

export interface NativePhaseTime {
  /** Wall milliseconds, summed over the phase's runs in the pump. */
  wall: number;
  /** Process CPU milliseconds (user + system, all threads). */
  cpu: number;
  runs: number;
}

export interface NativePumpSample {
  /** `performance.now()` at the pump's start. */
  readonly start: number;
  /** Since the previous pump's start: the run loop's period. */
  readonly interval: number;
  /** Since the previous pump ended: the run loop's work between pumps
   *  (promise continuations, timers, the app's async work, the loop's own
   *  sleep), wall and process CPU. */
  readonly gapWall: number;
  readonly gapCpu: number;
  wall: number;
  cpu: number;
  /** The driver's segment label when the pump ran (`mark`). */
  readonly mark: string;
  phases: Partial<Record<NativeFramePhase, NativePhaseTime>>;
  /** Frames handed to the OS this pump. */
  presented: number;
  /** A draw skipped: two frames already on the GPU. */
  inFlightSkips: number;
  /** When the pump read OS events, on the OS's media clock (ms, as
   *  `CACurrentMediaTime`): a script that posts input stamped on the same
   *  clock measures how long each waited. Null with no event. */
  eventsReadAt: number | null;
  /** `present()` answered false (no drawable). */
  presentRefused: number;
  geometryChanged: number;
  surfacePixels: number;
  /** Retained scene nodes of the drawn windows' trees. */
  nodes: number;
  gpuLatencyMs: number;
  /** When the screen last showed a frame of a window drawn this pump, as
   *  the host saw it before the draw (ms, `CACurrentMediaTime` clock): the
   *  distinct values over a run are the display's own present cadence, which
   *  the pump interval need not match. Null when nothing was drawn. */
  presentedAt: number | null;
  /** The display's vsync nearest `presentedAt`, from the host's passive
   *  display link (ms, the same clock): `presentedAt - vsyncAt` places the
   *  present against the display. Null when nothing was drawn or the host
   *  has no link. */
  vsyncAt: number | null;
  /** The host's GPU time of its last timed frame (`YORE_SKIA_GPU_TIME=1`). */
  gpuFrameMs: number;
  /** The renderer's own phases for the frames drawn this pump, ms. */
  render: Record<string, number>;
  /** The output damage of the last frame drawn this pump, as a share of
   *  its surface (1: whole). */
  damageFraction: number | null;
  /** Frames drawn at buffer age 1: only their damage was recomposed. */
  agedFrames: number;
  /** Layout flushes so far (`YORE_SKIA_FLUSH_DEBUG=1`): running totals at
   *  the sample's end, so consecutive samples differ by the turn and the
   *  gap before it. */
  flushes?: { flushes: number; skipped: number; ms: number };
  /** The turn watch's counts and inclusive times (ms) for this pump and the
   *  gap before it (turn-watch.ts): wheel events and their distance, scroll
   *  distance applied, tiles built, kept and disposed, patches applied. */
  turn?: Record<string, number>;
}

/** The most samples kept: the newest, about seven minutes of 120 Hz pumps.
 *  A profile left on in a long session drops its oldest past this, a tenth
 *  at a time, rather than growing without bound. */
export const NATIVE_FRAME_SAMPLES_KEPT = 50_000;

/** Drops the oldest of `samples` past `kept`, a tenth of `kept` at a time
 *  (so trimming costs nothing per pump on average); returns how many. */
export function keepNewest(samples: unknown[], kept: number): number {
  if (samples.length <= kept) return 0;
  const drop = samples.length - Math.floor(kept * 0.9);
  samples.splice(0, drop);
  return drop;
}

interface Collector {
  readonly samples: NativePumpSample[];
  /** Samples dropped (oldest first) to stay within the cap. */
  dropped: number;
  current: NativePumpSample | null;
  last: number;
  lastEnd: number;
  lastEndCpu: number;
  mark: string;
}

let collector: Collector | null | undefined;

/** The part of a native host's `process` this profile reads: its CPU clock.
 *  The sdk tree has no Node types; a browser host has no `process`, and its
 *  samples carry no CPU time. */
interface HostProcess {
  cpuUsage?(): { user: number; system: number };
}
function hostProcess(): HostProcess | undefined {
  return (globalThis as { process?: HostProcess }).process;
}

// A host's own switch (the macOS app: `YORE_NATIVE_FRAME_PROFILE=1`), bound by
// its root like the flush watch's (skia-flush-debug.ts): this module never
// reads a host's environment itself.
let boundSwitch: (() => boolean) | null = null;

/** Bind a host's own switch for the profile (`on()` true turns it on), beside
 *  the storage key. The answer is decided at the first pump and kept; binding
 *  or unbinding before a profile is collecting decides it again. Returns the
 *  unbind. */
export function bindFrameProfileSwitch(on: () => boolean): () => void {
  boundSwitch = on;
  if (!collector) collector = undefined;
  return () => {
    if (boundSwitch !== on) return;
    boundSwitch = null;
    if (!collector) collector = undefined;
  };
}

function flagged(): boolean {
  if (boundSwitch?.() === true) return true;
  try {
    return readLocalStorage("yore.native.frameProfile") === "1";
  } catch {
    return false;
  }
}

function cpuNow(): number {
  const usage = hostProcess()?.cpuUsage?.();
  if (!usage) return 0;
  return (usage.user + usage.system) / 1000;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function install(): Collector {
  const c: Collector = {
    samples: [],
    dropped: 0,
    current: null,
    last: 0,
    lastEnd: 0,
    lastEndCpu: 0,
    mark: "",
  };
  // The renderer's phases come with every drawSurface while profiling. Its
  // own install reads its flag once (the first drawSurface): install it
  // first, so that read cannot turn the collector off again.
  installSkiaPerformance();
  skiaFrameProfiler.enabled = true;
  enableTurnWatch();
  skiaFrameProfiler.subscribe((frame: SkiaFrameSample) => {
    const sample = c.current;
    if (!sample) return;
    for (const [name, phase] of Object.entries(frame.phases))
      sample.render[name] = (sample.render[name] ?? 0) + phase.duration;
    sample.render["frame"] = (sample.render["frame"] ?? 0) + frame.duration;
    if (frame.damage) sample.damageFraction = frame.damage.fraction;
  });
  (globalThis as { yoreNativeFrames?: unknown }).yoreNativeFrames = {
    dump: () => c.samples.map((sample) => ({ ...sample })),
    /** Samples dropped to stay within `NATIVE_FRAME_SAMPLES_KEPT`. */
    dropped: () => c.dropped,
    reset: () => {
      c.samples.length = 0;
      c.dropped = 0;
    },
    mark: (label: string) => {
      c.mark = label;
    },
  };
  return c;
}

/** The samples so far as JSON (times rounded to µs), or null when the
 *  profile is off; the host writes it out (`YORE_NATIVE_FRAME_PROFILE_OUT`). */
export function nativeFrameProfileJson(): string | null {
  const c = nativeFrameProfile();
  if (!c) return null;
  return JSON.stringify(
    c.samples.map((sample) => ({
      ...sample,
      wall: round(sample.wall),
      cpu: round(sample.cpu),
      interval: round(sample.interval),
    })),
  );
}

/** The active collector, or null when the profile is off (read once). */
export function nativeFrameProfile(): Collector | null {
  if (collector === undefined) collector = flagged() ? install() : null;
  return collector;
}

/** Labels the pumps that follow (a driver's segment). */
export function markNativeFrames(label: string): void {
  const c = nativeFrameProfile();
  if (c) c.mark = label;
}

/** Opens a pump sample; returns its closer. A no-op when off. */
export function beginNativePump(): () => void {
  const c = nativeFrameProfile();
  // One sample a run-loop turn: a host pump inside the loop's sample joins it.
  if (!c || c.current) return noop;
  // A later install of the renderer's profile (its flag unset) must not
  // turn its phases off under us.
  skiaFrameProfiler.enabled = true;
  const start = performance.now();
  const cpu = cpuNow();
  const sample: NativePumpSample = {
    start,
    interval: c.last ? start - c.last : 0,
    gapWall: c.lastEnd ? start - c.lastEnd : 0,
    gapCpu: c.lastEnd ? cpu - c.lastEndCpu : 0,
    wall: 0,
    cpu: 0,
    mark: c.mark,
    phases: {},
    presented: 0,
    inFlightSkips: 0,
    eventsReadAt: null,
    presentRefused: 0,
    geometryChanged: 0,
    surfacePixels: 0,
    nodes: 0,
    gpuLatencyMs: 0,
    presentedAt: null,
    vsyncAt: null,
    gpuFrameMs: 0,
    render: {},
    damageFraction: null,
    agedFrames: 0,
  };
  c.last = start;
  c.current = sample;
  return () => {
    c.lastEnd = performance.now();
    c.lastEndCpu = cpuNow();
    sample.wall = c.lastEnd - start;
    sample.cpu = c.lastEndCpu - cpu;
    const flushes = skiaFlushTotals();
    if (flushes) sample.flushes = flushes;
    const turn = takeTurnWatch();
    if (turn) sample.turn = turn;
    c.samples.push(sample);
    const dropped = keepNewest(c.samples, NATIVE_FRAME_SAMPLES_KEPT);
    if (dropped && !c.dropped)
      console.warn(
        `[native-frames] over ${String(NATIVE_FRAME_SAMPLES_KEPT)} samples: dropping the oldest`,
      );
    c.dropped += dropped;
    c.current = null;
  };
}

/** Runs `run` as one `phase` of the open pump. */
export function nativePhase<T>(phase: NativeFramePhase, run: () => T): T {
  const c = collector;
  const sample = c?.current;
  if (!sample) return run();
  const start = performance.now();
  const cpu = cpuNow();
  try {
    return run();
  } finally {
    const time = (sample.phases[phase] ??= { wall: 0, cpu: 0, runs: 0 });
    time.wall += performance.now() - start;
    time.cpu += cpuNow() - cpu;
    time.runs++;
  }
}

/** Counts and readings of the open pump. */
export function noteNativePump(update: (sample: NativePumpSample) => void): void {
  const sample = collector?.current;
  if (sample) update(sample);
}

function noop() {}
