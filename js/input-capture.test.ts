import { describe, expect, test } from "bun:test";
import { ATTR_CAPTURE_INPUT, isInputCaptured } from "./input-capture.ts";

describe("isInputCaptured", () => {
  test("false when nothing is locked or focused", () => {
    expect(isInputCaptured({ pointerLockElement: null, activeElement: null })).toBe(false);
  });

  test("true when pointer is locked (cursor captured by guest)", () => {
    expect(
      isInputCaptured({
        pointerLockElement: { hasAttribute: () => false },
        activeElement: null,
      }),
    ).toBe(true);
  });

  test("true when a data-capture-input element is focused", () => {
    expect(
      isInputCaptured({
        pointerLockElement: null,
        activeElement: { hasAttribute: (n) => n === ATTR_CAPTURE_INPUT },
      }),
    ).toBe(true);
  });

  test("true when a data-capture-input canvas is focused inside a shadow root", () => {
    const canvas = { hasAttribute: (n: string) => n === ATTR_CAPTURE_INPUT };
    expect(
      isInputCaptured({
        pointerLockElement: null,
        activeElement: {
          hasAttribute: () => false,
          shadowRoot: { activeElement: canvas },
        },
      }),
    ).toBe(true);
  });

  test("false when focused element lacks the capture marker", () => {
    expect(
      isInputCaptured({
        pointerLockElement: null,
        activeElement: { hasAttribute: () => false },
      }),
    ).toBe(false);
  });

  test("false when shadow-focused element lacks the capture marker", () => {
    expect(
      isInputCaptured({
        pointerLockElement: null,
        activeElement: {
          hasAttribute: () => false,
          shadowRoot: { activeElement: { hasAttribute: () => false } },
        },
      }),
    ).toBe(false);
  });
});
