import type { MotionKeyframe, MotionSequence } from "../../motion.ts";

const frame = (offset: number, pose: Omit<MotionKeyframe, "offset"> = {}): MotionKeyframe => ({
  offset,
  ...pose,
});
const sequence = (
  durationMs: number,
  frames: readonly MotionKeyframe[],
  easing: MotionSequence["easing"] = "ease-in-out",
): MotionSequence => ({ durationMs, frames, easing });
const process = [frame(0), frame(0.5, { scaleX: 0.97, scaleY: 0.97, opacity: 0.8 }), frame(1)];
const celebrate = [
  frame(0),
  frame(0.25, { translateY: -8, scaleX: 1.04, scaleY: 1.04 }),
  frame(0.5),
  frame(0.75, { translateY: -5, scaleX: 1.03, scaleY: 1.03 }),
  frame(1),
];

/** The character's complete visual vocabulary, shared by every host. */
export const CHARACTER_GESTURES = {
  nod: sequence(700, [
    frame(0),
    frame(0.35, { translateY: 4, scaleY: 0.96 }),
    frame(0.7, { translateY: -1 }),
    frame(1),
  ]),
  shake: sequence(700, [
    frame(0),
    frame(0.2, { rotateDegrees: -8 }),
    frame(0.5, { rotateDegrees: 8 }),
    frame(0.8, { rotateDegrees: -5 }),
    frame(1),
  ]),
  wave: sequence(1200, [
    frame(0),
    frame(0.2, { rotateDegrees: -9 }),
    frame(0.4, { rotateDegrees: 7 }),
    frame(0.6, { rotateDegrees: -7 }),
    frame(0.8, { rotateDegrees: 5 }),
    frame(1),
  ]),
  celebrate: sequence(1400, celebrate),
  sad: sequence(1400, [frame(0), frame(1, { translateY: 4, rotateDegrees: -3, saturation: 0.7 })]),
  // The original scale precedes translation, so its translated endpoint is scaled too.
  surprised: {
    ...sequence(
      900,
      [frame(0), frame(0.3, { scaleX: 1.12, scaleY: 1.12, translateY: -3 }), frame(1)],
      "ease-out",
    ),
    translationSpace: "local",
  },
  confused: sequence(1100, [
    frame(0),
    frame(0.25, { rotateDegrees: 6 }),
    frame(0.5, { rotateDegrees: -6 }),
    frame(0.75, { rotateDegrees: 3 }),
    frame(1),
  ]),
  think: sequence(1600, [
    frame(0),
    frame(0.4, { rotateDegrees: -7 }),
    frame(0.7, { rotateDegrees: -7 }),
    frame(1),
  ]),
  listen: {
    ...sequence(1200, [
      frame(0),
      frame(0.5, {
        rotateDegrees: 7,
        translateY: -1,
      }),
      frame(1),
    ]),
    translationSpace: "local",
  },
  process: sequence(1600, process),
  announce: sequence(900, [
    frame(0),
    frame(0.5, { translateY: -4, scaleX: 1.03, scaleY: 1.03 }),
    frame(1),
  ]),
  magic: sequence(1200, celebrate),
  blink: sequence(600, process),
  idle: sequence(1200, process),
  show: sequence(700, [frame(0, { scaleX: 0.4, scaleY: 0.4, opacity: 0 }), frame(1)], "ease-out"),
  hide: sequence(700, [frame(0), frame(1, { scaleX: 0.4, scaleY: 0.4, opacity: 0 })], "ease-in"),
  "gesture-left": sequence(900, [
    frame(0),
    frame(0.5, { translateX: -6, rotateDegrees: -6 }),
    frame(1),
  ]),
  "gesture-right": sequence(900, [
    frame(0),
    frame(0.5, { translateX: 6, rotateDegrees: 6 }),
    frame(1),
  ]),
  "gesture-up": sequence(900, [
    frame(0),
    frame(0.5, { translateY: -7, scaleX: 1.03, scaleY: 1.03 }),
    frame(1),
  ]),
  "gesture-down": sequence(900, [frame(0), frame(0.5, { translateY: 5, scaleY: 0.95 }), frame(1)]),
} as const;

export type AssistantGesture = keyof typeof CHARACTER_GESTURES;
