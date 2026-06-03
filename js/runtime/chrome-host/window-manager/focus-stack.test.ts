import { test, expect } from "bun:test";
import { Z, createZAllocator, bandOf, raise, drop, topMost, focusPrevious } from "./focus-stack.ts";

// ── Z banding ──────────────────────────────────────────────────────────────

test("z layers are ordered and non-overlapping", () => {
  expect(Z.sticky).toBeLessThan(Z.windowBase);
  expect(Z.windowBase).toBeLessThan(Z.alwaysOnTop);
  expect(Z.alwaysOnTop).toBeLessThan(Z.taskbar);
  expect(Z.taskbar).toBeLessThan(Z.modal);
  expect(Z.modal).toBeLessThan(Z.saver);
});

test("allocator increments within a band and stays in-class", () => {
  const z = createZAllocator();
  const a = z.next("window");
  const b = z.next("window");
  expect(b).toBe(a + 1);
  expect(a).toBeGreaterThan(Z.windowBase);
  expect(b).toBeLessThan(Z.alwaysOnTop);
});

test("each band increments independently", () => {
  const z = createZAllocator();
  const w = z.next("window");
  const s = z.next("sticky");
  const t = z.next("alwaysOnTop");
  expect(s).toBeLessThan(Z.windowBase);
  expect(w).toBeGreaterThanOrEqual(Z.windowBase);
  expect(w).toBeLessThan(Z.alwaysOnTop);
  expect(t).toBeGreaterThanOrEqual(Z.alwaysOnTop);
  expect(t).toBeLessThan(Z.modal);
});

test("a band wraps back to its base before reaching the next band's floor", () => {
  const z = createZAllocator();
  // Exhaust the sticky band (sticky..windowBase) and assert it never reaches
  // windowBase — wraps inside [sticky, windowBase).
  let max = 0;
  for (let i = 0; i < (Z.windowBase - Z.sticky) * 3; i++) {
    const v = z.next("sticky");
    expect(v).toBeGreaterThan(Z.sticky);
    expect(v).toBeLessThan(Z.windowBase);
    max = Math.max(max, v);
  }
  expect(max).toBe(Z.windowBase - 1);
});

test("bandOf maps flags to bands", () => {
  expect(bandOf({})).toBe("window");
  expect(bandOf({ sticky: true })).toBe("sticky");
  expect(bandOf({ alwaysOnTop: true })).toBe("alwaysOnTop");
  // sticky wins over alwaysOnTop (matches v1: a sticky stays in its band).
  expect(bandOf({ sticky: true, alwaysOnTop: true })).toBe("sticky");
});

// ── Focus stack ordering ─────────────────────────────────────────────────

test("raise pushes a new key to the top", () => {
  expect(raise([], "a")).toEqual(["a"]);
  expect(raise(["a"], "b")).toEqual(["a", "b"]);
});

test("raise lifts an existing key without duplicating it", () => {
  expect(raise(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
  expect(raise(["a", "b", "c"], "c")).toEqual(["a", "b", "c"]);
});

test("raise is pure (does not mutate input)", () => {
  const stack = ["a", "b"];
  const next = raise(stack, "a");
  expect(stack).toEqual(["a", "b"]);
  expect(next).toEqual(["b", "a"]);
  expect(next).not.toBe(stack);
});

test("drop removes a key", () => {
  expect(drop(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  expect(drop(["a"], "x")).toEqual(["a"]);
});

test("topMost returns the most-recently raised eligible key", () => {
  const stack = ["a", "b", "c"];
  expect(topMost(stack)).toBe("c");
  // Exclude c (e.g. minimized) → b is next.
  expect(topMost(stack, (k) => k !== "c")).toBe("b");
  expect(topMost([], () => true)).toBeNull();
});

test("topMost skips ineligible keys from the top down", () => {
  const stack = ["a", "b", "c", "d"];
  // c and d are sticky/minimized → a..b eligible, b is top-most eligible.
  expect(topMost(stack, (k) => k === "a" || k === "b")).toBe("b");
});

test("focusPrevious finds the next eligible window excluding the closing one", () => {
  const stack = ["a", "b", "c"];
  // Closing c → focus b.
  expect(focusPrevious(stack, () => true, "c")).toBe("b");
  // Closing c, but b is minimized → focus a.
  expect(focusPrevious(stack, (k) => k !== "b", "c")).toBe("a");
  // Nothing else eligible → null.
  expect(focusPrevious(["c"], () => true, "c")).toBeNull();
});

test("activation ordering end-to-end: raise/drop keeps a coherent stack", () => {
  let s: string[] = [];
  s = raise(s, "calc");
  s = raise(s, "notes");
  s = raise(s, "mail");
  expect(topMost(s)).toBe("mail");
  // Click back on calc.
  s = raise(s, "calc");
  expect(s).toEqual(["notes", "mail", "calc"]);
  expect(topMost(s)).toBe("calc");
  // Close calc → previous is mail.
  const prev = focusPrevious(s, () => true, "calc");
  expect(prev).toBe("mail");
  s = drop(s, "calc");
  expect(topMost(s)).toBe("mail");
});
