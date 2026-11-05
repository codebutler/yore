import { motionEase } from "../platform/renderer/motion-easing.ts";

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

const MOTION_PROPERTIES: readonly (keyof MotionPose)[] = [
  "translateX",
  "translateY",
  "scaleX",
  "scaleY",
  "rotateDegrees",
  "opacity",
  "saturation",
];

/** Sample a sequence. Easing applies between keyframes, including held poses. */
export function sampleMotion(sequence: MotionSequence, elapsedMs: number): Required<MotionPose> {
  const progress = Math.max(0, Math.min(1, elapsedMs / sequence.durationMs));
  const frames = sequence.frames;
  if (frames.length === 0) throw new Error("Motion sequence has no keyframes");
  const next = frames.findIndex((frame) => frame.offset > progress);
  const a = frames[next < 0 ? frames.length - 1 : Math.max(0, next - 1)];
  const b = next < 0 ? a : frames[next];
  if (!a || !b) throw new Error("Motion sequence has an incomplete keyframe range");
  const t =
    a === b ? 0 : motionEase((progress - a.offset) / (b.offset - a.offset), sequence.easing);
  const result = { ...REST };
  for (const key of MOTION_PROPERTIES) {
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
  const first = sequence.frames[0];
  const last = sequence.frames.at(-1);
  if (
    !Number.isFinite(sequence.durationMs) ||
    sequence.durationMs <= 0 ||
    sequence.frames.length < 2 ||
    first?.offset !== 0 ||
    last?.offset !== 1 ||
    sequence.frames.some(
      (frame, i) =>
        Object.values(frame).some((value) => !Number.isFinite(value)) ||
        (i > 0 && frame.offset <= (sequence.frames[i - 1]?.offset ?? Infinity)),
    )
  ) {
    throw new Error("Motion requires a positive duration and ordered finite keyframes from 0 to 1");
  }
}
