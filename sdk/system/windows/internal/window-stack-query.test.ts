import { afterEach, expect, test } from "bun:test";
import {
  frontmostWindowAt,
  hasWindowStack,
  installWindowStack,
} from "../../../platform/window-stack.ts";
import { frontmostAt, type StackedWindow } from "./window-stack-query.ts";

function win(
  id: string,
  frame: { left: number; top: number; width: number; height: number },
  z: number,
  shown = true,
): StackedWindow {
  return { frameId: () => id, shown: () => shown, frame: () => frame, z: () => z };
}

const a = win("a", { left: 0, top: 0, width: 100, height: 100 }, 101);
const b = win("b", { left: 50, top: 50, width: 100, height: 100 }, 102);

test("the highest window containing the point wins", () => {
  expect(frontmostAt([a, b], 60, 60)).toBe("b");
  expect(frontmostAt([b, a], 60, 60)).toBe("b");
  expect(frontmostAt([a, b], 10, 10)).toBe("a");
  expect(frontmostAt([a, b], 140, 140)).toBe("b");
});

test("hidden windows and points outside every frame are ignored", () => {
  const hidden = win("h", { left: 0, top: 0, width: 500, height: 500 }, 900, false);
  expect(frontmostAt([a, hidden], 10, 10)).toBe("a");
  expect(frontmostAt([a, b], 400, 400)).toBeNull();
  expect(frontmostAt([], 0, 0)).toBeNull();
});

test("left/top edges are inside, right/bottom edges are outside", () => {
  expect(frontmostAt([a], 0, 0)).toBe("a");
  expect(frontmostAt([a], 100, 50)).toBeNull();
  expect(frontmostAt([a], 50, 100)).toBeNull();
});

test("a z tie goes to the later window", () => {
  const c = win("c", { left: 0, top: 0, width: 100, height: 100 }, 101);
  expect(frontmostAt([a, c], 10, 10)).toBe("c");
});

let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  uninstall = null;
});

test("the platform slot answers null until a stack is installed, and uninstall restores", () => {
  expect(hasWindowStack()).toBe(false);
  expect(frontmostWindowAt(1, 1)).toBeNull();
  const outer = installWindowStack((_x, _y, exclude) => (exclude === "outer" ? null : "outer"));
  const inner = installWindowStack(() => "inner");
  expect(hasWindowStack()).toBe(true);
  expect(frontmostWindowAt(1, 1)).toBe("inner");
  inner();
  expect(frontmostWindowAt(1, 1)).toBe("outer");
  expect(frontmostWindowAt(1, 1, "outer")).toBeNull();
  uninstall = outer;
});

test("excludeFrameId looks beneath a dragged window", () => {
  const floatWin = win("float", { left: 40, top: 40, width: 120, height: 120 }, 700);
  expect(frontmostAt([a, b, floatWin], 60, 60)).toBe("float");
  expect(frontmostAt([a, b, floatWin], 60, 60, "float")).toBe("b");
  expect(frontmostAt([a, floatWin], 60, 60, "float")).toBe("a");
});
