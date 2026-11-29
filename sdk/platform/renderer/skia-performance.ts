import { requiredValue as checkedInvariant } from "../required-value.ts";
import { propertyAt } from "../../std/record.ts";
// Opt-in bounded CPU frame capture. This measures submission, NOT GPU completion;
// a host that can time its GPU attaches that later (`noteSkiaGpuTime`).
import { storageHost } from "../storage-host.ts";

export type SkiaFramePhase =
  | "observe"
  | "compose"
  | "patch"
  | "submit"
  | "acquire"
  | "effects"
  | "post"
  | "present"
  | "cursor";
export type SkiaPictureKind = "window" | "displayList";
type PictureRoots = Record<string, { kind: SkiaPictureKind; outcomes: Record<string, number> }>;
export interface SkiaFrameDamage {
  readonly rects: number;
  /** Damaged share of the output surface, 0..1. */
  readonly fraction: number;
  readonly bufferAge: number;
}
export interface SkiaFrameSample {
  readonly scope?: "renderer" | "desktop";
  /** Scheduler clock arrival minus the host's callback timestamp; absent for drawNow. */
  readonly scheduleDelay?: number;
  /** Scheduler callback timestamp minus the previous callback's; absent on the first frame and for drawNow. */
  readonly interval?: number;
  /** Output damage the frame presented; absent when the frame did not note any.
   *  A `drawNow` frame presents the whole surface (a host that reads pixels
   *  in `present`, a screenshot or a retried present, gets all of it), so it
   *  records fraction 1 even when its compose drew nothing new: the number is
   *  what the host was handed, not what the renderer redrew. */
  readonly damage?: SkiaFrameDamage;
  readonly start: number;
  readonly duration: number;
  readonly roots: number;
  readonly outcome: "presented" | "skipped" | "error";
  readonly phases: Partial<Record<SkiaFramePhase, { start: number; duration: number }>>;
  readonly pictures: Readonly<Record<string, number>>;
  readonly pictureRoots: PictureRoots;
  /** GPU time of the frame's own work, ms, attached when the host learns it
   * (frames later): native Metal, the union of Skia's command-buffer spans;
   * browser, a WebGL TIME_ELAPSED query from acquire to the surface flush
   * (`yore.skia.gpuTimerDebug`). Absent when the host could not time it. */
  readonly gpuMs?: number;
  /** Native only: the frame's whole GPU window (marker start to present end),
   * ms, idle while the CPU composed included. */
  readonly gpuSpanMs?: number;
}
/** A GPU time as it arrived, keyed by its frame's `start`. */
export interface SkiaFrameGpuTime {
  readonly start: number;
  readonly gpuMs: number;
  readonly gpuSpanMs?: number;
}

function copySample(sample: SkiaFrameSample): SkiaFrameSample {
  return {
    ...sample,
    ...(sample.damage ? { damage: { ...sample.damage } } : {}),
    phases: Object.fromEntries(
      Object.entries(sample.phases).map(([key, phase]) => [key, { ...phase }]),
    ),
    pictures: { ...sample.pictures },
    pictureRoots: Object.fromEntries(
      Object.entries(sample.pictureRoots).map(([id, root]) => [
        id,
        { kind: root.kind, outcomes: { ...root.outcomes } },
      ]),
    ),
  };
}

/** Fixed storage: long captures overwrite old frames without growing memory. */
export class SkiaFrameProfiler {
  #samples: SkiaFrameSample[] = [];
  #next = 0;
  #gpu: SkiaFrameGpuTime[] = [];
  readonly #listeners = new Set<(sample: SkiaFrameSample) => void>();
  enabled = false;
  constructor(readonly capacity = 240) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Invalid frame capacity");
  }
  record(sample: SkiaFrameSample): void {
    if (!this.enabled) return;
    this.#samples[this.#next] = sample;
    this.#next = (this.#next + 1) % this.capacity;
    for (const listener of this.#listeners) {
      try {
        listener(copySample(sample));
      } catch (error) {
        // A diagnostic consumer must not turn a successful presentation into
        // a renderer failure. Remove it so one bad listener cannot spam frames.
        this.#listeners.delete(listener);
        console.error("[skia-performance] frame subscriber failed", error);
      }
    }
  }
  /** Observe enabled recordings without polling or losing samples at ring wrap.
   * Each consumer owns its copy. Unsubscribing does not change profiling state. */
  subscribe(listener: (sample: SkiaFrameSample) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  reset(): void {
    this.#samples = [];
    this.#next = 0;
    this.#gpu = [];
  }
  /** Attaches a GPU time to the recorded frame that began at `start` (if it is
   * still in the ring) and keeps it in the GPU list, which outlives the ring. */
  recordGpu(time: SkiaFrameGpuTime): void {
    if (!this.enabled) return;
    if (this.#gpu.length >= this.capacity * 4) this.#gpu.splice(0, this.capacity);
    this.#gpu.push(time);
    const i = this.#samples.findIndex((sample) => sample.start === time.start);
    if (i >= 0)
      this.#samples[i] = {
        ...checkedInvariant(this.#samples[i], "required this.#samples[i]"),
        gpuMs: time.gpuMs,
        ...(time.gpuSpanMs !== undefined ? { gpuSpanMs: time.gpuSpanMs } : {}),
      };
  }
  /** The GPU times that arrived since the last reset, oldest first. */
  gpuTimes(): SkiaFrameGpuTime[] {
    return this.#gpu.map((time) => ({ ...time }));
  }
  frames(): SkiaFrameSample[] {
    const ordered =
      this.#samples.length < this.capacity
        ? this.#samples
        : [...this.#samples.slice(this.#next), ...this.#samples.slice(0, this.#next)];
    // Diagnostic callers cannot mutate the retained ring.
    return ordered.map(copySample);
  }
  trace() {
    return {
      displayTimeUnit: "ms",
      traceEvents: this.frames().flatMap((sample) => [
        {
          name: sample.scope === "desktop" ? "Skia desktop CPU frame" : "Skia CPU frame",
          cat: "skia",
          ph: "X",
          pid: 1,
          tid: 1,
          ts: sample.start * 1000,
          dur: sample.duration * 1000,
          args: {
            roots: sample.roots,
            outcome: sample.outcome,
            pictures: sample.pictures,
            pictureRoots: sample.pictureRoots,
            scope: sample.scope ?? "renderer",
            scheduleDelay: sample.scheduleDelay,
            interval: sample.interval,
            damage: sample.damage,
            gpuMs: sample.gpuMs,
            gpuSpanMs: sample.gpuSpanMs,
          },
        },
        ...Object.entries(sample.phases).map(([name, phase]) => ({
          name,
          cat: "skia",
          ph: "X",
          pid: 1,
          tid: 1,
          ts: phase.start * 1000,
          dur: phase.duration * 1000,
        })),
      ]),
    };
  }
}

export const skiaFrameProfiler = new SkiaFrameProfiler();
let installed = false;
let active: {
  start: number;
  scope: "renderer" | "desktop";
  phases: SkiaFrameSample["phases"];
  pictures: Record<string, number>;
  pictureRoots: PictureRoots;
  damage?: SkiaFrameDamage;
} | null = null;

export function installSkiaPerformance(): void {
  if (installed) return;
  try {
    skiaFrameProfiler.enabled = storageHost().local.get("yore.skia.performance") === "1";
  } catch {
    return;
  } // A headless host may use the exported collector directly.
  installed = true;
  (globalThis as { yoreSkiaPerformance?: unknown }).yoreSkiaPerformance = {
    start: () => {
      skiaFrameProfiler.reset();
      skiaFrameProfiler.enabled = true;
    },
    stop: () => {
      skiaFrameProfiler.enabled = false;
      return skiaFrameProfiler.frames();
    },
    reset: () => {
      skiaFrameProfiler.reset();
    },
    frames: () => skiaFrameProfiler.frames(),
    gpu: () => skiaFrameProfiler.gpuTimes(),
    trace: () => skiaFrameProfiler.trace(),
  };
}

/** The `start` of the desktop frame being drawn, the key a host's later GPU
 * time is attached by; undefined when no frame is being profiled. */
export function currentSkiaFrameStart(): number | undefined {
  return active?.scope === "desktop" ? active.start : undefined;
}

/** A host's GPU time for the frame that began at `start`; see SkiaFrameSample.gpuMs. */
export function noteSkiaGpuTime(start: number, gpuMs: number, gpuSpanMs?: number): void {
  skiaFrameProfiler.recordGpu({
    start,
    gpuMs,
    ...(gpuSpanMs !== undefined ? { gpuSpanMs } : {}),
  });
}

export function noteSkiaPhase(phase: SkiaFramePhase, start: number, duration: number): void {
  if (active) active.phases[phase] = { start, duration };
}

/** Records the output damage of the frame in progress; a no-op outside a frame. */
export function noteSkiaDamage(rects: number, fraction: number, bufferAge: number): void {
  if (active) active.damage = { rects, fraction, bufferAge };
}

/** Host phases are nested within the desktop sample; cursor is inside post. */
export function profileSkiaPhase<T>(phase: SkiaFramePhase, run: () => T): T {
  if (!active) return run();
  const start = performance.now();
  try {
    return run();
  } finally {
    noteSkiaPhase(phase, start, performance.now() - start);
  }
}
export function noteSkiaPicture(id: number, kind: SkiaPictureKind, outcome: string): void {
  if (!active) return;
  active.pictures[outcome] = (active.pictures[outcome] ?? 0) + 1;
  const root = propertyAt(active.pictureRoots, String(id)) ?? { kind, outcomes: {} };
  active.pictureRoots[id] = root;
  root.outcomes[outcome] = (root.outcomes[outcome] ?? 0) + 1;
}

/** Nest-safe and exception-safe; the disabled path does not read a clock. */
export function profileSkiaFrame(
  roots: number,
  draw: () => boolean,
  scope: "renderer" | "desktop" = "renderer",
  scheduleDelay?: number,
  interval?: number,
): boolean {
  if (!skiaFrameProfiler.enabled) return draw();
  // drawSurface also runs standalone in CPU hosts. Inside a desktop frame it
  // contributes its phases to that frame instead of creating a duplicate row.
  if (scope === "renderer" && active?.scope === "desktop") return draw();
  const previous = active;
  const start = performance.now();
  const frame = { start, scope, phases: {}, pictures: {}, pictureRoots: {} };
  active = frame;
  let outcome: SkiaFrameSample["outcome"] = "error";
  try {
    const presented = draw();
    outcome = presented ? "presented" : "skipped";
    return presented;
  } finally {
    active = previous;
    const { start: _start, ...recorded } = frame;
    skiaFrameProfiler.record({
      start,
      duration: performance.now() - start,
      roots,
      outcome,
      scheduleDelay,
      interval,
      ...recorded,
    });
  }
}
