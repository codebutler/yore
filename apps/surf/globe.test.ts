import { expect, test } from "bun:test";
import { GLOBE_SIZE, GLOBE_STEPS, globePixels } from "./globe.ts";

const rows = (step: number) =>
  Array.from({ length: GLOBE_SIZE }, (_, y) =>
    Array.from(globePixels(step).slice(y * GLOBE_SIZE, (y + 1) * GLOBE_SIZE), (value) =>
      " .#".charAt(value),
    ).join(""),
  );

test("the globe is a round of lines, the far side's seen through it", () => {
  const globe = rows(0);
  expect(globe[0]?.trim()).toMatch(/^#+$/);
  expect(globe.every((row) => row.trim().startsWith("#") && row.trim().endsWith("#"))).toBe(true);
  expect(globe.join("")).toContain(".");
});

test("each step turns it, and it is itself again at the next meridian", () => {
  const seen = new Set(Array.from({ length: GLOBE_STEPS }, (_, step) => rows(step).join("\n")));
  expect(seen.size).toBe(GLOBE_STEPS);
  expect(rows(GLOBE_STEPS)).toEqual(rows(0));
});
