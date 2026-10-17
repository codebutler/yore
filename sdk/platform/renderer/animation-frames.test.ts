import { expect, test } from "bun:test";
import { animationSample, easeInOut, pulseBackground } from "./animation-frames.ts";

test("ease-in-out is CSS's curve", () => {
  expect(easeInOut(0)).toBeCloseTo(0, 5);
  expect(easeInOut(0.5)).toBeCloseTo(0.5, 5);
  expect(easeInOut(1)).toBeCloseTo(1, 5);
  expect(easeInOut(0.25)).toBeCloseTo(0.1291, 3);
});

test("a pulse dims to its low frame and back over one period", () => {
  const pulse = { kind: "pulse", durationMs: 1000 } as const;
  expect(animationSample(pulse, 0).opacity).toBeCloseTo(0.85, 5);
  expect(animationSample(pulse, 500).opacity).toBeCloseTo(1, 5);
  expect(animationSample(pulse, 1000).opacity).toBeCloseTo(0.85, 5);
});

test("attention swells and fades together", () => {
  const sample = animationSample({ kind: "attention", durationMs: 1400 }, 700);
  expect(sample.scale).toBeCloseTo(1.3, 5);
  expect(sample.opacity).toBeCloseTo(0.6, 5);
});

test("a marquee jumps across half its strip in steps", () => {
  const marquee = { kind: "marquee", durationMs: 1000, steps: 4 } as const;
  expect(animationSample(marquee, 0).translateX).toBeCloseTo(0, 5);
  expect(animationSample(marquee, 260).translateX).toBeCloseTo(-0.125, 5);
  expect(animationSample(marquee, 999).translateX).toBeCloseTo(-0.375, 5);
});

test("a background pulse mixes toward its second colour mid-period", () => {
  const animation = {
    kind: "background-pulse",
    durationMs: 1000,
    from: { token: "window" },
    to: { token: "accent", opacity: 0.3 },
  } as const;
  expect(animationSample(animation, 0).mix).toBeCloseTo(0, 5);
  expect(pulseBackground(animation, 0)).toEqual(animation.from);
  expect(pulseBackground(animation, 1)).toEqual(animation.to);
  expect(pulseBackground(animation, 0.5)).toEqual({
    mix: [animation.to, animation.from],
    ratio: 0.5,
  });
});
