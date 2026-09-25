import { expect, test } from "bun:test";
import { prefersDark } from "./color-scheme.ts";
import { effect } from "../std/signal.ts";
import { recordingEnvironment } from "./test-environment.ts";

test("color schemes update independently and release their subscription with the environment", () => {
  const a = recordingEnvironment(),
    b = recordingEnvironment();
  let scheme: "light" | "dark" = "light";
  const listeners = new Set<() => void>();
  const initial = a.environment.services.preferences.read();
  a.environment.services.preferences.read = () => ({ ...initial, colorScheme: scheme });
  a.environment.services.preferences.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const seen: boolean[] = [];
  const stop = effect(() => {
    seen.push(prefersDark(a.environment));
  });
  expect(prefersDark(a.environment)).toBe(false);
  expect(listeners.size).toBe(1);
  expect(prefersDark(b.environment)).toBe(false);
  scheme = "dark";
  for (const listener of listeners) listener();
  expect(seen).toEqual([false, true]);
  expect(prefersDark(b.environment)).toBe(false);
  stop();
  a.environment.dispose();
  expect(listeners.size).toBe(0);
  expect(() => prefersDark(a.environment)).toThrow("disposed");
  b.environment.dispose();
});
