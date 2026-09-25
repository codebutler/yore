import { describe, expect, test, beforeEach } from "bun:test";
import { snapEnabled, setSnapEnabled } from "./window-snap-prefs.ts";

describe("window-snap-prefs", () => {
  beforeEach(() => {
    setSnapEnabled(true);
  });

  test("defaults to on", () => {
    expect(snapEnabled()).toBe(true);
  });

  test("setSnapEnabled(false) reads back", () => {
    expect(setSnapEnabled(false)).toBe(false);
    expect(snapEnabled()).toBe(false);
  });

  test("setSnapEnabled(true) re-enables", () => {
    setSnapEnabled(false);
    setSnapEnabled(true);
    expect(snapEnabled()).toBe(true);
  });
});
