import { expect, test } from "bun:test";
import { prefersReducedMotion } from "./motion-preference.ts";
import { recordingEnvironment } from "../test-environment.ts";

test("motion preference follows the explicitly selected environment", () => {
  const animated = recordingEnvironment(320, false);
  const reduced = recordingEnvironment(320, true);
  try {
    expect(prefersReducedMotion(animated.environment)).toBe(false);
    expect(prefersReducedMotion(reduced.environment)).toBe(true);
    expect(prefersReducedMotion(animated.environment)).toBe(false);
  } finally {
    animated.environment.dispose();
    reduced.environment.dispose();
  }
});
