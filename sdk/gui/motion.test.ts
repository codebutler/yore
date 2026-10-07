import { expect, test } from "bun:test";
import { sampleMotion, validateMotion, type MotionSequence } from "./motion.ts";
import { Box } from "./internal/widgets/box.ts";
import { recordingEnvironment } from "./test-environment.ts";

const motion: MotionSequence = {
  durationMs: 1000,
  easing: "ease-in-out",
  frames: [{ offset: 0 }, { offset: 0.5, translateY: 10, opacity: 0.5 }, { offset: 1 }],
};
test("keyframe easing applies per interval with exact endpoints", () => {
  expect(sampleMotion(motion, 0).translateY).toBe(0);
  expect(sampleMotion(motion, 250).translateY).toBeCloseTo(5);
  expect(sampleMotion(motion, 500).translateY).toBe(10);
  expect(sampleMotion(motion, 750).opacity).toBeCloseTo(0.75);
  expect(sampleMotion(motion, 1000).translateY).toBe(0);
  expect(() => validateMotion({ ...motion, durationMs: 0 })).toThrow();
  expect(() => validateMotion({ ...motion, frames: [{ offset: 0 }, { offset: 0 }] })).toThrow();
});
test("cancelling pending and playing motion restores paint and releases the host clock", () => {
  const { environment, scheduler } = recordingEnvironment(320, false);
  const box = new Box().opacity(0.6).rotate(10);
  box.keyframes(motion).stopKeyframes();
  environment.mount(box);
  scheduler.flush();
  expect(scheduler.pending).toBe(0);
  box.keyframes(motion);
  scheduler.advance(500);
  expect(box.state.paint.opacity).toBeCloseTo(0.3);
  box.stopKeyframes();
  scheduler.flush();
  expect(box.state.paint.opacity).toBe(0.6);
  expect(box.state.paint.transform?.rotateDegrees).toBe(10);
  expect(scheduler.pending).toBe(0);
  box.keyframes(motion);
  scheduler.flush();
  box.dispose();
  expect(scheduler.pending).toBe(0);
  environment.dispose();
});

test("local translations follow the interpolated rotation and scale", () => {
  const pose = sampleMotion(
    {
      durationMs: 1000,
      easing: "linear",
      translationSpace: "local",
      frames: [
        { offset: 0 },
        { offset: 1, translateY: -4, scaleX: 2, scaleY: 2, rotateDegrees: 180 },
      ],
    },
    500,
  );
  expect(pose.translateX).toBeCloseTo(3);
  expect(pose.translateY).toBeCloseTo(0);
});
