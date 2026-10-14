import { bindPreferences } from "../../../platform/preferences.ts";
import { themePreferences } from "../../../platform/theme-palette.ts";
import { afterEach, expect, test } from "bun:test";
import { animDuration } from "./anim-speed.ts";

let release: (() => void) | null = null;
function reduceMotion(on: boolean) {
  release = bindPreferences({
    read: () => ({ ...themePreferences(false, on, "blue"), accent: "blue" }),
    subscribe: () => () => {},
  });
}
afterEach(() => {
  release?.();
  release = null;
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
