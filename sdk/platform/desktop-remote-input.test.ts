import { expect, test } from "bun:test";
import { remoteDesktopPointerId } from "./desktop-remote-input.ts";

test("remote pointer IDs stay outside browser pointer IDs and within safe integers", () => {
  expect(remoteDesktopPointerId(1)).toBeGreaterThan(0xffffffff);
  expect(remoteDesktopPointerId(16)).toBeLessThan(Number.MAX_SAFE_INTEGER);
  expect(() => remoteDesktopPointerId(17)).toThrow();
});
