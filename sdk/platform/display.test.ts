import { expect, test } from "bun:test";
import { bindDisplayHost, controlBounds, onWindowResize, type DisplayHost } from "./display.ts";

test("display delegates real resize subscriptions and control geometry to its owner", () => {
  const listeners = new Set<() => void>();
  const bounds = { left: 8, top: 12, right: 38, bottom: 32, width: 30, height: 20 };
  const host: DisplayHost = {
    onWindowResize(callback) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    controlBounds: (id) => (id === "control" ? bounds : null),
  };
  const release = bindDisplayHost(host);
  let stop = () => {};
  try {
    let calls = 0;
    stop = onWindowResize(() => {
      calls++;
    });
    expect(controlBounds("control")).toEqual(bounds);
    expect(controlBounds("missing")).toBeNull();
    for (const listener of listeners) listener();
    expect(calls).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
    expect(() => bindDisplayHost(host)).toThrow("already bound");
  } finally {
    stop();
    release();
  }
  // Rebinding the same object is a new acquisition: the old disposer is inert.
  const replacement = bindDisplayHost(host);
  try {
    release();
    release();
    expect(controlBounds("control")).toEqual(bounds);
    expect(() => bindDisplayHost(host)).toThrow("already bound");
  } finally {
    replacement();
    replacement();
  }
  const finalRelease = bindDisplayHost(host);
  finalRelease();
  expect(() => controlBounds("control")).toThrow("Desktop display host is not bound");
  expect(() => onWindowResize(() => {})).toThrow("Desktop display host is not bound");
});
