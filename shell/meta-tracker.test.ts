import { expect, test } from "bun:test";
import {
  bindInputObservers,
  onGlobalPointerPosition,
  type KeySample,
} from "../sdk/platform/input.ts";
import {
  bindLifecycleHost,
  isPageHidden,
  onVisibilityChange,
  onPageHide,
} from "../sdk/platform/lifecycle.ts";
import { on } from "../sdk/system/bus.ts";
import { installMetaTracker, TOPIC_META_TAP } from "./meta-tracker.ts";

function observers(failVisibility = false) {
  const keys = new Set<(sample: KeySample) => void>();
  const blur = new Set<() => void>();
  const visibility = new Set<(hidden: boolean) => void>();
  const pointer = new Set<(value: { x: number; y: number }) => void>();
  const suspend = new Set<() => void>();
  const userActivity = new Set<() => void>();
  const idleActivity = new Set<() => void>();
  const awarenessActivity = new Set<() => void>();
  let hidden = false;
  const subscribe = <T>(set: Set<T>, callback: T) => {
    set.add(callback);
    return () => {
      set.delete(callback);
    };
  };
  const input = {
    onUserActivity: (fn: () => void) => subscribe(userActivity, fn),
    onIdleResetActivity: (fn: () => void) => subscribe(idleActivity, fn),
    onAwarenessActivity: (fn: () => void) => subscribe(awarenessActivity, fn),
    onGlobalKeys: (fn: (sample: KeySample) => void) => subscribe(keys, fn),
    onWindowBlur: (fn: () => void) => subscribe(blur, fn),
    onGlobalPointerPosition: (fn: (value: { x: number; y: number }) => void) =>
      subscribe(pointer, fn),
    isAppInputCaptured: () => false,
  };
  const lifecycle = {
    onUnhandledRejection: () => () => {},
    isPageHidden: () => hidden,
    onPageHide: (fn: () => void) => subscribe(suspend, fn),
    onVisibilityChange: (fn: (value: boolean) => void) => {
      if (failVisibility) throw new Error("visibility subscription failed");
      return subscribe(visibility, fn);
    },
  };
  return {
    input,
    lifecycle,
    keys,
    blur,
    visibility,
    pointer,
    suspend,
    hide(value: boolean) {
      hidden = value;
      for (const fn of visibility) fn(value);
    },
    key(kind: "down" | "up", key = "Meta") {
      const sample: KeySample = {
        kind,
        key,
        code: key,
        keyCode: 0,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: kind === "down",
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      };
      for (const fn of keys) fn(sample);
    },
  };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("meta tracker rolls back prior acquisitions when visibility registration fails", () => {
  const host = observers(true);
  const input = bindInputObservers(host.input);
  const lifecycle = bindLifecycleHost(host.lifecycle);
  try {
    expect(() => installMetaTracker()).toThrow("visibility subscription failed");
    expect(host.keys.size).toBe(0);
    expect(host.blur.size).toBe(0);
  } finally {
    lifecycle();
    input();
  }
});

test("real host observations retain Meta tap, hidden/chord cancellation and pending timer disposal", async () => {
  const host = observers();
  const input = bindInputObservers(host.input);
  const lifecycle = bindLifecycleHost(host.lifecycle);
  let taps = 0;
  const stopTap = on(TOPIC_META_TAP, () => taps++);
  const stop = installMetaTracker();
  try {
    expect(installMetaTracker()).toBe(stop);
    host.key("down");
    host.key("up");
    await pause(100);
    expect(taps).toBe(1);
    host.key("down");
    host.key("up");
    host.hide(true);
    await pause(100);
    expect(taps).toBe(1);
    host.hide(false);
    await pause(10);
    host.key("down");
    host.key("down", "c");
    host.key("up");
    await pause(100);
    expect(taps).toBe(1);
    await pause(10);
    host.key("down");
    host.key("up");
    stop();
    await pause(100);
    expect(taps).toBe(1);
    expect(host.keys.size + host.blur.size + host.visibility.size).toBe(0);
  } finally {
    stop();
    stopTap();
    lifecycle();
    input();
  }
});

test("host observer bindings preserve values and exact replacement lifetime", () => {
  const host = observers();
  const input = bindInputObservers(host.input);
  const lifecycle = bindLifecycleHost(host.lifecycle);
  const values: unknown[] = [];
  const stops = [
    onGlobalPointerPosition((value) => values.push(value)),
    onVisibilityChange((value) => values.push(value)),
    onPageHide(() => values.push("suspend")),
  ];
  try {
    for (const fn of host.pointer) fn({ x: 12, y: 34 });
    host.hide(true);
    for (const fn of host.suspend) fn();
    expect(isPageHidden()).toBe(true);
    expect(values).toEqual([{ x: 12, y: 34 }, true, "suspend"]);
    expect(() => bindLifecycleHost(host.lifecycle)).toThrow("already bound");
    expect(() => bindInputObservers(host.input)).toThrow("already bound");
    lifecycle();
    input();
    const nextInput = bindInputObservers(host.input);
    const nextLifecycle = bindLifecycleHost(host.lifecycle);
    try {
      lifecycle();
      input();
      expect(isPageHidden()).toBe(true);
    } finally {
      nextLifecycle();
      nextInput();
    }
  } finally {
    for (const stop of stops) stop();
    lifecycle();
    input();
  }
  expect(host.pointer.size + host.visibility.size + host.suspend.size).toBe(0);
});
