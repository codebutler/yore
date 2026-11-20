import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { Step } from "./itinerary.ts";
import { createReader, spokenMiles, spokenStep, type SpeechVoice } from "./speak.ts";

const MI = 1609.344;
function step(kind: Step["kind"], over: Partial<Step> = {}): Step {
  return { kind, heading: "E", legMeters: 0, totalMeters: 0, clock: 0, path: [], ...over };
}
const I80 = { kind: "I" as const, number: "80", name: "80" };

describe("spokenStep", () => {
  test("spoken text for a step uses spoken shield names", () => {
    const s = step("continue", { road: I80, toward: "Cheyenne", legMeters: 378 * MI });
    expect(spokenStep(s)).toBe("Continue on Interstate 80 toward Cheyenne for 378 miles");
  });
  test("a ferry is read with its crossing", () => {
    const s = step("ferry", {
      road: { kind: "S", name: "Glastonbury-Rocky Hill Ferry" },
      toward: "Glastonbury",
      legMeters: 0.5 * MI,
    });
    expect(spokenStep(s)).toBe(
      "Take the Glastonbury-Rocky Hill Ferry toward Glastonbury for 0.5 miles",
    );
  });
  test("distances", () => {
    expect(spokenMiles(0.3 * MI)).toBe("less than a mile");
    expect(spokenMiles(4.26 * MI)).toBe("4.3 miles");
    expect(spokenMiles(1.02 * MI)).toBe("1 mile");
    expect(spokenMiles(12.4 * MI)).toBe("12 miles");
  });
  test("point rows have no distance", () => {
    expect(spokenStep(step("arrive", { near: "Denver, CO", legMeters: 5 * MI }))).toBe(
      "Arrive Denver, CO",
    );
  });
});

describe("createReader", () => {
  function setup(n: number) {
    const spoken: string[] = [];
    const resolvers: ((v: boolean) => void)[] = [];
    const picks: (number | null)[] = [];
    let stops = 0;
    const voice: SpeechVoice = {
      speak: (t) => {
        spoken.push(t);
        return new Promise((r) => resolvers.push(r));
      },
      stop: () => {
        stops++;
        resolvers.splice(0).forEach((r) => {
          r(false);
        });
      },
    };
    const steps = Array.from({ length: n }, (_, i) =>
      step("continue", { toward: `T${String(i)}` }),
    );
    const reader = createReader({
      steps: () => steps,
      voice: () => voice,
      select: (i) => picks.push(i),
    });
    return { reader, spoken, resolvers, picks, stops: () => stops };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test("selects each step in order and ends", async () => {
    const t = setup(2);
    t.reader.start();
    expect(t.reader.reading.get()).toBe(true);
    expect(t.picks).toEqual([0]);
    requiredFixtureValue(t.resolvers.shift(), "expected t.resolvers.shift()")(true);
    await tick();
    expect(t.picks).toEqual([0, 1]);
    requiredFixtureValue(t.resolvers.shift(), "expected t.resolvers.shift()")(true);
    await tick();
    expect(t.reader.reading.get()).toBe(false);
  });
  test("a second toggle stops and speaks no more", async () => {
    const t = setup(3);
    t.reader.toggle();
    t.reader.toggle();
    await tick();
    expect(t.reader.reading.get()).toBe(false);
    expect(t.picks).toEqual([0]);
    expect(t.stops()).toBe(1);
    expect(t.spoken.length).toBe(1);
  });
});
