import { expect, test } from "bun:test";
import { windowHandle } from "../sdk/platform/window.ts";
import { minimizeWindow } from "./window-actions.ts";

function fakeDirtyWindow() {
  const attributes = new Map<string, string>([
    ["data-dirty", "1"],
    ["label", "Draft"],
  ]);
  const classes = new Set(["active", "visible"]);
  return {
    classList: {
      contains: (name: string) => classes.has(name),
      toggle: (name: string, force?: boolean) => {
        const enabled = force ?? !classes.has(name);
        if (enabled) classes.add(name);
        else classes.delete(name);
        return enabled;
      },
    },
    dataset: {} as Record<string, string>,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    hasAttribute: (name: string) => attributes.has(name),
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
  };
}

test("minimize preserves a dirty window without entering close policy", () => {
  const frame = windowHandle(fakeDirtyWindow());

  minimizeWindow(frame);

  expect(frame.flag("minimized")).toBe(true);
  expect(frame.flag("active")).toBe(false);
  expect(frame.flag("visible")).toBe(true);
  expect(frame.flag("closed")).toBe(false);
  expect(frame.flag("dirty")).toBe(true);
});
