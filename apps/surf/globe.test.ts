import { expect, test } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import { createGlobe, GLOBE_SIZE, GLOBE_STEPS, globePixels } from "./globe.ts";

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

test("it keeps a timer only while a page loads in a window somebody can see", () => {
  const running = new Set<unknown>();
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const timer = start(fn, ms);
    running.add(timer);
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = (timer) => {
    running.delete(timer);
    stop(timer);
  };
  try {
    const loading = signal(false);
    const suspended = signal(false);
    const globe = createGlobe(loading, { isSuspended: () => suspended.get() });
    expect(running.size).toBe(0);
    loading.set(true);
    expect(running.size).toBe(1);
    suspended.set(true);
    expect(running.size).toBe(0);
    suspended.set(false);
    expect(running.size).toBe(1);
    loading.set(false);
    expect(running.size).toBe(0);
    globe.dispose();
  } finally {
    globalThis.setTimeout = start;
    globalThis.clearTimeout = stop;
  }
});

test("it says in words whether a page is loading", () => {
  const loading = signal(false);
  const globe = createGlobe(loading, { isSuspended: () => false });
  expect([globe.getRole(), globe.getAriaLabel()]).toEqual(["status", "Idle"]);
  loading.set(true);
  expect(globe.getAriaLabel()).toBe("Loading…");
  globe.dispose();
});
