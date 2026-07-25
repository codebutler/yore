import { expect, test } from "bun:test";
import { createActivityEmitter } from "./device-activity.ts";

test("pulse is a no-op until onActivity is registered", () => {
  const a = createActivityEmitter(50);
  expect(() => a.pulse("network")).not.toThrow();
});

test("pulse delivers the kind to the listener", () => {
  const a = createActivityEmitter(50);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(k));
  a.pulse("audio");
  a.pulse("network");
  expect(seen).toEqual(["audio", "network"]);
});

test("per-kind throttle drops back-to-back pulses", () => {
  const a = createActivityEmitter(10_000);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(k));
  a.pulse("network");
  a.pulse("network");
  a.pulse("network");
  expect(seen).toEqual(["network"]);
});

test("throttle is independent per kind", () => {
  const a = createActivityEmitter(10_000);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(k));
  a.pulse("network");
  a.pulse("audio");
  a.pulse("network");
  expect(seen).toEqual(["network", "audio"]);
});
