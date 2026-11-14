import { expect, test } from "bun:test";
import { activityKey, createActivityEmitter } from "./device-activity.ts";

test("activityKey joins kind and optional id", () => {
  expect(activityKey("hdd")).toBe("hdd");
  expect(activityKey("hdd", "root")).toBe("hdd:root");
});

test("pulse is a no-op until onActivity is registered", () => {
  const a = createActivityEmitter(50);
  expect(() => {
    a.pulse("network");
  }).not.toThrow();
});

test("pulse delivers the activity key to the listener", () => {
  const a = createActivityEmitter(50);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(activityKey(k.kind, k.id)));
  a.pulse("audio");
  a.pulse("network");
  a.pulse("hdd", "root");
  expect(seen).toEqual(["audio", "network", "hdd:root"]);
});

test("per-key throttle drops back-to-back pulses", () => {
  const a = createActivityEmitter(10_000);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(activityKey(k.kind, k.id)));
  a.pulse("network");
  a.pulse("network");
  a.pulse("network");
  expect(seen).toEqual(["network"]);
});

test("throttle is independent per kind", () => {
  const a = createActivityEmitter(10_000);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(activityKey(k.kind, k.id)));
  a.pulse("network");
  a.pulse("audio");
  a.pulse("network");
  expect(seen).toEqual(["network", "audio"]);
});

test("throttle is independent per id within a kind", () => {
  const a = createActivityEmitter(10_000);
  const seen: string[] = [];
  a.onActivity((k) => seen.push(activityKey(k.kind, k.id)));
  a.pulse("hdd", "root");
  a.pulse("hdd", "yorevfs");
  a.pulse("hdd", "root");
  expect(seen).toEqual(["hdd:root", "hdd:yorevfs"]);
});

test("emitter methods return undefined even when the listener returns a value", () => {
  const activity = createActivityEmitter(0);
  expect(activity.onActivity(() => ({ type: "consume" }))).toBeUndefined();
  expect(activity.pulse("network")).toBeUndefined();
});
