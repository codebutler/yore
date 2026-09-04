import { expect, test } from "bun:test";
import { hostsEnabled, windowEffectsCompositor } from "./compositor.ts";

test("compositor capability is inert without the browser canvas extension", () => {
  expect(hostsEnabled()).toBe(false);
  expect(windowEffectsCompositor.hostsEnabled()).toBe(false);
  expect(windowEffectsCompositor.animationDuration(480)).toBe(480);
});
