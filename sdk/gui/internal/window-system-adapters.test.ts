import { expect, test } from "bun:test";
import { windowSystemDouble } from "./testing/window-system-double.ts";
import { Window, windowSystem } from "./widgets/window.ts";
import {
  registerWindowSystemAdapter,
  registeredWindowSystemAdapter,
} from "./window-system-adapters.ts";

// These controls deliberately construct unbranded fixtures at the test boundary.
const unbranded = (): Window => ({}) as Window;

test("an unregistered structural fixture is rejected", () => {
  const fixture = unbranded();
  expect(registeredWindowSystemAdapter(fixture)).toBeUndefined();
  expect(() => windowSystem(fixture)).toThrow(TypeError);
});

test("registration keeps facade identity until release", () => {
  const fixture = unbranded();
  const frameId = () => 42;
  const system = windowSystemDouble({ frameId });
  const release = registerWindowSystemAdapter(fixture, system);
  try {
    expect(registeredWindowSystemAdapter(fixture)).toBe(system);
    expect(windowSystem(fixture)).toBe(system);
    expect(Object.getOwnPropertyDescriptor(system, "frameId")?.value).toBe(frameId);
    expect(system.frameId()).toBe(42);
    expect(() => system.frameMounted()).toThrow(TypeError);
  } finally {
    release();
  }
  expect(registeredWindowSystemAdapter(fixture)).toBeUndefined();
  expect(() => windowSystem(fixture)).toThrow(TypeError);
});

test("duplicate registration is rejected without replacing the first adapter", () => {
  const fixture = unbranded();
  const first = windowSystemDouble({});
  const release = registerWindowSystemAdapter(fixture, first);
  try {
    expect(() => registerWindowSystemAdapter(fixture, windowSystemDouble({}))).toThrow(
      "already registered",
    );
    expect(windowSystem(fixture)).toBe(first);
  } finally {
    release();
  }
});

test("stale and repeated releases cannot delete a later entry using the same facade", () => {
  const fixture = unbranded();
  const system = windowSystemDouble({});
  const releaseFirst = registerWindowSystemAdapter(fixture, system);
  releaseFirst();
  const releaseNext = registerWindowSystemAdapter(fixture, system);
  try {
    releaseFirst();
    expect(windowSystem(fixture)).toBe(system);
  } finally {
    releaseNext();
    releaseNext();
  }
  expect(registeredWindowSystemAdapter(fixture)).toBeUndefined();
});

test("a real Window always retains its private facade and registration owns no lifecycle", () => {
  const window = new Window();
  let disposed = false;
  window.own(() => {
    disposed = true;
  });
  const original = windowSystem(window);
  const release = registerWindowSystemAdapter(window, windowSystemDouble({ frameId: () => -1 }));
  try {
    expect(windowSystem(window)).toBe(original);
    expect(windowSystem(window).frameId()).not.toBe(-1);
    release();
    expect(disposed).toBe(false);
    expect(windowSystem(window)).toBe(original);
  } finally {
    release();
    window.dispose();
  }
  expect(disposed).toBe(true);
});
