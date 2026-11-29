import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { CUES } from "./cues.ts";

test("every cue is short and quiet", () => {
  for (const steps of Object.values(CUES)) {
    expect(steps.length).toBeGreaterThan(0);
    for (const s of steps) {
      expect(s.volume).toBeLessThanOrEqual(0.05);
      expect((s.delay ?? 0) + s.duration + s.decay).toBeLessThan(0.2);
      expect(s.frequency).toBeGreaterThan(0);
    }
  }
});

test("open rises, close falls", () => {
  expect(CUES.open[1].frequency).toBeGreaterThan(CUES.open[0].frequency);
  expect(
    requiredFixtureValue(
      CUES.close[0].endFrequency,
      "open rises, close falls requires CUES.close[0].endFrequency",
    ),
  ).toBeLessThan(CUES.close[0].frequency);
});
