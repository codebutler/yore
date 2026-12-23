import { expect, test } from "bun:test";
import type { LinuxScreen } from "../../../sdk/platform/native/linux/display.ts";
import { isLoginWell } from "./login-health.ts";

function screen(has: { lit?: boolean; shows?: boolean; goes?: boolean } = {}) {
  let lit = has.lit ?? true;
  let presentedFrame = 7;
  let asked = 0;
  return {
    asked: () => asked,
    isLit: () => lit,
    peer: { poll: () => ({ presentedFrame }) },
    drawFrame() {
      asked++;
    },
    shown() {
      if (has.goes) lit = false;
      if (has.shows ?? true) presentedFrame++;
      return Promise.resolve();
    },
  };
}
const display = (hears: boolean, ...enabled: boolean[]) => ({
  hears: () => hears,
  screens: () => enabled.map((on) => ({ enabled: on }) as LinuxScreen),
});

test("it is well when a frame it asks for is shown and the keys are heard", async () => {
  const well = screen();
  expect(await isLoginWell(well, display(true, true))).toBe(true);
  expect(well.asked()).toBe(1);
  expect(await isLoginWell(screen(), null)).toBe(true);
  expect(await isLoginWell(screen({ shows: false }), display(true, true))).toBe(false);
  expect(await isLoginWell(screen(), display(false, true))).toBe(false);
});

test("dark is no trouble with another session there or no monitor on, and is with one that cannot be lit", async () => {
  // Another session's screens are still those that were lit here.
  expect(await isLoginWell(screen({ lit: false }), display(true, true))).toBe(true);
  expect(await isLoginWell(screen({ lit: false }), display(true))).toBe(true);
  expect(await isLoginWell(screen({ lit: false }), display(true, false))).toBe(false);
  // It went dark while a frame was waited for.
  expect(await isLoginWell(screen({ shows: false, goes: true }), display(true, true))).toBe(true);
});
