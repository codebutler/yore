import { expect, test } from "bun:test";
import { bindGamepadHost, gamepadSnapshots } from "./gamepads.ts";
import { clearNativeGamepads, nativeGamepadEvent, nativeGamepadHost } from "./native/gamepads.ts";

test("native SDL controller events become standard-layout snapshots", () => {
  const release = bindGamepadHost(nativeGamepadHost);
  clearNativeGamepads();
  nativeGamepadEvent("added", 12);
  nativeGamepadEvent("button", 12, 0, 1); // south
  nativeGamepadEvent("button", 12, 11, 1); // d-pad up
  nativeGamepadEvent("axis", 12, 0, -32768);
  expect(gamepadSnapshots()[0]?.index).toBe(0);
  expect(gamepadSnapshots()[0]?.buttons[0]).toBe(true);
  expect(gamepadSnapshots()[0]?.buttons[12]).toBe(true);
  expect(gamepadSnapshots()[0]?.axes[0]).toBe(-1);
  nativeGamepadEvent("button", 12, 0, 0);
  expect(gamepadSnapshots()[0]?.buttons[0]).toBe(false);
  nativeGamepadEvent("added", 13);
  expect(gamepadSnapshots()[1]?.index).toBe(1);
  nativeGamepadEvent("removed", 12);
  expect(gamepadSnapshots()[0]?.index).toBe(1);
  nativeGamepadEvent("added", 14);
  expect(gamepadSnapshots()[1]?.index).toBe(0);
  nativeGamepadEvent("removed", 13);
  nativeGamepadEvent("removed", 14);
  expect(gamepadSnapshots()).toEqual([]);
  clearNativeGamepads();
  release();
  expect(gamepadSnapshots()).toEqual([]);
});
