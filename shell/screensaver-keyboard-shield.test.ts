import { expect, test } from "bun:test";
import type { KeyboardBroker } from "../sdk/platform/keyboard.ts";
import { ScreensaverKeyboardShield } from "./screensaver-keyboard-shield.ts";

function broker(name: string, calls: string[], throws = false): KeyboardBroker {
  return (registration, handler) => {
    calls.push(`register:${name}:${registration}`);
    if (throws) throw new Error(`${name} registration failed`);
    calls.push(`handled:${String(handler({ key: "Escape" } as never))}`);
    return () => calls.push(`dispose:${name}`);
  };
}

test("a retained guard moves from the exact old broker to a new broker", () => {
  const calls: string[] = [];
  const first = broker("first", calls);
  const second = broker("second", calls);
  const shield = new ScreensaverKeyboardShield();
  let inputs = 0;

  const input = () => {
    inputs++;
    return true;
  };
  shield.acquire(first, input);
  shield.acquire(first, input);
  expect(shield.current(first)).toBe(true);
  shield.acquire(second, input);

  expect(shield.current(first)).toBe(false);
  expect(shield.current(second)).toBe(true);
  expect(inputs).toBe(2);
  expect(calls).toEqual([
    "register:first:screensaver",
    "handled:true",
    "dispose:first",
    "register:second:screensaver",
    "handled:true",
  ]);
  shield.release();
  expect(calls.at(-1)).toBe("dispose:second");
});

test("throwing replacement registration retires the old receipt and owns nothing", () => {
  const calls: string[] = [];
  const first = broker("first", calls);
  const failing = broker("failing", calls, true);
  const replacement = broker("replacement", calls);
  const shield = new ScreensaverKeyboardShield();

  shield.acquire(first, () => true);
  expect(() => shield.acquire(failing, () => true)).toThrow("failing registration failed");
  expect(shield.current(first)).toBe(false);
  expect(shield.current(failing)).toBe(false);
  expect(() => {
    shield.release();
  }).not.toThrow();

  shield.acquire(replacement, () => true);
  expect(shield.current(replacement)).toBe(true);
  expect(calls).toEqual([
    "register:first:screensaver",
    "handled:true",
    "dispose:first",
    "register:failing:screensaver",
    "register:replacement:screensaver",
    "handled:true",
  ]);
  shield.release();
});

test("reentrant old-disposer acquisition supersedes the outer broker without overwrite", () => {
  const shield = new ScreensaverKeyboardShield();
  const calls: string[] = [];
  let nested!: ReturnType<ScreensaverKeyboardShield["acquire"]>;
  const replacement = broker("replacement", calls);
  const outer = broker("outer", calls);
  const first: KeyboardBroker = () => () => {
    calls.push("dispose:first");
    nested = shield.acquire(replacement, () => true);
  };
  shield.acquire(first, () => true);

  const stale = shield.acquire(outer, () => true);

  expect(stale.current()).toBe(false);
  expect(nested.current()).toBe(true);
  expect(shield.current(replacement)).toBe(true);
  expect(calls).toEqual(["dispose:first", "register:replacement:screensaver", "handled:true"]);
  shield.release();
});

test("reentrant broker acquisition owns the replacement and cleans the returned orphan", () => {
  const shield = new ScreensaverKeyboardShield();
  const calls: string[] = [];
  const replacement = broker("replacement", calls);
  let nested!: ReturnType<ScreensaverKeyboardShield["acquire"]>;
  const outer: KeyboardBroker = () => {
    calls.push("register:outer");
    nested = shield.acquire(replacement, () => true);
    return () => void calls.push("dispose:outer-orphan");
  };

  const stale = shield.acquire(outer, () => true);

  expect(stale.current()).toBe(false);
  expect(nested.current()).toBe(true);
  expect(calls).toEqual([
    "register:outer",
    "register:replacement:screensaver",
    "handled:true",
    "dispose:outer-orphan",
  ]);
  shield.release();
});

test("throwing orphan cleanup preserves a broker callback's replacement acquisition", () => {
  const shield = new ScreensaverKeyboardShield();
  const calls: string[] = [];
  const replacement = broker("replacement", calls);
  let nested!: ReturnType<ScreensaverKeyboardShield["acquire"]>;
  const outer: KeyboardBroker = () => {
    calls.push("register:outer");
    nested = shield.acquire(replacement, () => true);
    return () => {
      calls.push("dispose:outer-orphan");
      throw new Error("orphan disposal failed");
    };
  };

  expect(() => shield.acquire(outer, () => true)).toThrow("orphan disposal failed");

  expect(nested.current()).toBe(true);
  expect(shield.current(replacement)).toBe(true);
  expect(calls).toEqual([
    "register:outer",
    "register:replacement:screensaver",
    "handled:true",
    "dispose:outer-orphan",
  ]);
  shield.release();
});

test("throwing reentrant disposer preserves its callback-created replacement", () => {
  const shield = new ScreensaverKeyboardShield();
  const calls: string[] = [];
  const replacement = broker("replacement", calls);
  const never = broker("never", calls);
  let nested!: ReturnType<ScreensaverKeyboardShield["acquire"]>;
  const first: KeyboardBroker = () => () => {
    nested = shield.acquire(replacement, () => true);
    throw new Error("old disposal failed");
  };
  shield.acquire(first, () => true);

  expect(() => shield.acquire(never, () => true)).toThrow("old disposal failed");
  expect(nested.current()).toBe(true);
  expect(shield.current(replacement)).toBe(true);
  expect(calls).toEqual(["register:replacement:screensaver", "handled:true"]);
  shield.release();
});
