import { describe, expect, test } from "bun:test";
import { createIosInput } from "./input.ts";
import type { DesktopInputRouter } from "../../../sdk/system/windows/internal/desktop-input-router.ts";
import type { RawInputSample } from "../../../sdk/platform/input.ts";

// A program that follows the pointer across the whole desktop (an emulator
// carrying a drag past its window) subscribes to the desktop's pointer
// actions, which hear the input observers. The iOS app fed them nothing, so
// Berrrywine stopped the desktop as PuTTY's first window opened ("Desktop
// pointer actions are unavailable").
describe("iOS input", () => {
  test("each pointer sample is observed before it is routed", () => {
    const order: string[] = [];
    const observed: RawInputSample[] = [];
    const router = {
      pointer: () => {
        order.push("routed");
        return true;
      },
    } as unknown as DesktopInputRouter;
    const input = createIosInput({
      router,
      admission: { current: () => true },
      background: (x) => x < 50,
      capture() {},
      text() {},
      focus() {},
      observe(sample) {
        order.push(sample.type);
        observed.push(sample);
      },
    });
    // SDL mouse button down (kind 3) at (120, 80), the left button.
    expect(
      input.dispatch({ values: [3, 0, 120, 80, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0], text: "" }),
    ).toBe(true);
    expect(order).toEqual(["pointer", "mouse-pointer", "routed"]);
    const first = observed[0];
    if (first?.type !== "pointer") throw new Error("no pointer observed");
    expect(first.sample).toMatchObject({
      phase: "down",
      button: 0,
      buttons: 1,
      x: 120,
      y: 80,
      overChrome: true,
    });
  });
});
