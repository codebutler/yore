import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import {
  STANDARD_ANIMATIONS,
  GESTURES,
  resolveAnimation,
  directionFromTo,
  durationForSpeed,
  createAgent,
} from "./agent.ts";

test("every Standard Animation resolves to a known gesture category", () => {
  for (const name of STANDARD_ANIMATIONS) {
    const cat = resolveAnimation(name);
    expect(cat, `${name} should resolve`).not.toBeNull();
    expect(
      GESTURES[required(cat, `${name} must resolve`)],
      `${name} → ${String(cat)} must be a defined gesture`,
    ).toBeDefined();
  }
});

test("resolveAnimation is case- and whitespace-insensitive", () => {
  expect(resolveAnimation("Greet")).toBe("wave");
  expect(resolveAnimation("  greet ")).toBe("wave");
  expect(resolveAnimation("GREET")).toBe("wave");
  expect(resolveAnimation("Congratulate")).toBe("celebrate");
  expect(resolveAnimation("GestureLeft")).toBe("gesture-left");
});

test("resolveAnimation falls back to an embedded direction word", () => {
  expect(resolveAnimation("PointLeft")).toBe("gesture-left");
  expect(resolveAnimation("glance_up")).toBe("gesture-up");
});

test("resolveAnimation returns null for unknown / non-string names", () => {
  expect(resolveAnimation("Frobnicate")).toBeNull();
  expect(resolveAnimation("")).toBeNull();
  expect(resolveAnimation(null)).toBeNull();
  expect(resolveAnimation(42)).toBeNull();
});

test("directionFromTo picks the dominant axis", () => {
  // centre at (100,100)
  expect(directionFromTo(100, 100, 0, 110)).toBe("gesture-left");
  expect(directionFromTo(100, 100, 300, 110)).toBe("gesture-right");
  expect(directionFromTo(100, 100, 110, 0)).toBe("gesture-up");
  expect(directionFromTo(100, 100, 110, 300)).toBe("gesture-down");
});

test("durationForSpeed defaults to 1000 and treats non-positive as instant", () => {
  expect(durationForSpeed(undefined)).toBe(1000);
  expect(durationForSpeed(null)).toBe(1000);
  expect(durationForSpeed(500)).toBe(500);
  expect(durationForSpeed(0)).toBe(0);
  expect(durationForSpeed(-5)).toBe(0);
  expect(durationForSpeed("not a number")).toBe(0);
});

test("MoveTo routes value geometry and motion without a native window", async () => {
  const gestures: Array<string | null> = [];
  const moves: Array<{ left: number; top: number; durationMs: number }> = [];
  const agent = createAgent({
    setGesture: (gesture) => gestures.push(gesture),
    windowRect: () => ({ left: 10, top: 20, width: 100, height: 40 }),
    moveWindow: (left, top, durationMs) =>
      fixturePromise(() => {
        moves.push({ left, top, durationMs });
      }),
    speak: () => fixturePromise(() => {}),
    think: () => {},
    stopSpeak: () => {},
  });

  await agent.moveTo(25.4, 30.6, 0);
  expect(moves).toEqual([{ left: 25, top: 31, durationMs: 0 }]);
  expect(gestures).toEqual([null, "gesture-left"]);
  agent.stop();
  expect(gestures.at(-1)).toBeNull();
});
