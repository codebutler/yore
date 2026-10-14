/** A pose in a finite motion sequence. Omitted components use the identity pose. */
export interface MotionPose {
  readonly translateX?: number;
  readonly translateY?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly rotateDegrees?: number;
  readonly opacity?: number;
  readonly saturation?: number;
}

/** A pose at a fraction of the sequence's duration (0 through 1). */
export interface MotionKeyframe extends MotionPose {
  readonly offset: number;
}

/** One decorative animation, returning to the widget's resting paint when finished. */
export interface MotionSequence {
  readonly durationMs: number;
  readonly easing: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out";
  /** Translate in the parent axes (default) or the rotated/scaled local axes. */
  readonly translationSpace?: "parent" | "local";
  readonly frames: readonly MotionKeyframe[];
}

const REST: Required<MotionPose> = {
  translateX: 0,
  translateY: 0,
  scaleX: 1,
  scaleY: 1,
  rotateDegrees: 0,
  opacity: 1,
  saturation: 1,
};

/** Invert a cubic timing curve's time axis, matching the standard motion easings. */
function eased(progress: number, easing: MotionSequence["easing"]): number {
  if (easing === "linear" || progress <= 0 || progress >= 1) return progress;
  const [x1, y1, x2, y2] = {
    ease: [0.25, 0.1, 0.25, 1],
    "ease-in": [0.42, 0, 1, 1],
    "ease-out": [0, 0, 0.58, 1],
    "ease-in-out": [0.42, 0, 0.58, 1],
  }[easing];
  const sample = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let low = 0,
    high = 1;
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2;
    if (sample(t, x1, x2) < progress) low = t;
    else high = t;
  }
  return sample((low + high) / 2, y1, y2);
}

/** Sample a sequence. Easing applies between keyframes, including held poses. */
export function sampleMotion(sequence: MotionSequence, elapsedMs: number): Required<MotionPose> {
  const progress = Math.max(0, Math.min(1, elapsedMs / sequence.durationMs));
  const frames = sequence.frames;
  const next = frames.findIndex((frame) => frame.offset > progress);
  const a = frames[next < 0 ? frames.length - 1 : Math.max(0, next - 1)];
  const b = next < 0 ? a : frames[next];
  const t = a === b ? 0 : eased((progress - a.offset) / (b.offset - a.offset), sequence.easing);
  const result = { ...REST };
  for (const key of Object.keys(REST) as (keyof MotionPose)[]) {
    const start = a[key] ?? REST[key],
      end = b[key] ?? REST[key];
    result[key] = start + (end - start) * t;
  }
  if (sequence.translationSpace === "local") {
    const radians = (result.rotateDegrees * Math.PI) / 180;
    const x = result.translateX,
      y = result.translateY;
    result.translateX = result.scaleX * (Math.cos(radians) * x - Math.sin(radians) * y);
    result.translateY = result.scaleY * (Math.sin(radians) * x + Math.cos(radians) * y);
  }
  return result;
}

export function validateMotion(sequence: MotionSequence): void {
  if (
    !Number.isFinite(sequence.durationMs) ||
    sequence.durationMs <= 0 ||
    sequence.frames.length < 2 ||
    sequence.frames[0].offset !== 0 ||
    sequence.frames.at(-1)!.offset !== 1 ||
    sequence.frames.some(
      (frame, i) =>
        Object.values(frame).some((value) => !Number.isFinite(value)) ||
        (i > 0 && frame.offset <= sequence.frames[i - 1].offset),
    )
  ) {
    throw new Error("Motion requires a positive duration and ordered finite keyframes from 0 to 1");
  }
}
