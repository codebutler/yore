import { afterEach, expect, test } from "bun:test";
import { animDuration } from "./anim-speed.ts";

const env = globalThis as typeof globalThis & { matchMedia?: unknown };
const original = env.matchMedia;

function reduceMotion(on: boolean) {
  env.matchMedia = (query: string) => ({
    matches: on && query === "(prefers-reduced-motion: reduce)",
  });
}

afterEach(() => {
  env.matchMedia = original;
});

test("reduced motion collapses every effect to 1 ms, never 0", () => {
  reduceMotion(true);
  expect(animDuration(350)).toBe(1);
  expect(animDuration(0)).toBe(1);
});

test("without reduced motion the base duration passes through", () => {
  reduceMotion(false);
  expect(animDuration(350)).toBe(350);
});
