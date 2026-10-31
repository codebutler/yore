// Opt-in bounded CPU frame capture. This measures submission, NOT GPU completion.
import { storageHost } from "../storage-host.ts";

export type SkiaFramePhase = "observe" | "compose" | "patch" | "submit";
export type SkiaPictureKind = "window" | "displayList";
type PictureRoots = Record<string, { kind: SkiaPictureKind; outcomes: Record<string, number> }>;
export interface SkiaFrameSample {
  readonly start: number;
  readonly duration: number;
  readonly roots: number;
  readonly outcome: "presented" | "skipped" | "error";
  readonly phases: Partial<Record<SkiaFramePhase, { start: number; duration: number }>>;
  readonly pictures: Readonly<Record<string, number>>;
  readonly pictureRoots: PictureRoots;
}

/** Fixed storage: long captures overwrite old frames without growing memory. */
export class SkiaFrameProfiler {
  #samples: SkiaFrameSample[] = [];
  #next = 0;
  enabled = false;
  constructor(readonly capacity = 240) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Invalid frame capacity");
  }
  record(sample: SkiaFrameSample): void {
    if (!this.enabled) return;
    this.#samples[this.#next] = sample;
    this.#next = (this.#next + 1) % this.capacity;
  }
  reset(): void {
    this.#samples = [];
    this.#next = 0;
  }
  frames(): SkiaFrameSample[] {
    const ordered =
      this.#samples.length < this.capacity
        ? this.#samples
        : [...this.#samples.slice(this.#next), ...this.#samples.slice(0, this.#next)];
    // Diagnostic callers cannot mutate the retained ring.
    return ordered.map((sample) => ({
      ...sample,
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
    }));
  }
  trace() {
    return {
      displayTimeUnit: "ms",
      traceEvents: this.frames().flatMap((sample) => [
        {
          name: "Skia CPU frame",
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
  phases: SkiaFrameSample["phases"];
  pictures: Record<string, number>;
  pictureRoots: PictureRoots;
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
    reset: () => skiaFrameProfiler.reset(),
    frames: () => skiaFrameProfiler.frames(),
    trace: () => skiaFrameProfiler.trace(),
  };
}

export function noteSkiaPhase(phase: SkiaFramePhase, start: number, duration: number): void {
  if (active) active.phases[phase] = { start, duration };
}
export function noteSkiaPicture(id: number, kind: SkiaPictureKind, outcome: string): void {
  if (!active) return;
  active.pictures[outcome] = (active.pictures[outcome] ?? 0) + 1;
  const root = (active.pictureRoots[id] ??= { kind, outcomes: {} });
  root.outcomes[outcome] = (root.outcomes[outcome] ?? 0) + 1;
}

/** Nest-safe and exception-safe; the disabled path does not read a clock. */
export function profileSkiaFrame(roots: number, draw: () => boolean): boolean {
  if (!skiaFrameProfiler.enabled) return draw();
  const previous = active;
  const frame = { phases: {}, pictures: {}, pictureRoots: {} };
  active = frame;
  const start = performance.now();
  let outcome: SkiaFrameSample["outcome"] = "error";
  try {
    const presented = draw();
    outcome = presented ? "presented" : "skipped";
    return presented;
  } finally {
    active = previous;
    skiaFrameProfiler.record({
      start,
      duration: performance.now() - start,
      roots,
      outcome,
      ...frame,
    });
  }
}
