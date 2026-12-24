import { expect, test } from "bun:test";
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../sdk/platform/storage-host.ts";
import {
  isMonitorTrial,
  monitorChoices,
  publishMonitors,
  setMonitorChoices,
  setMonitorTrial,
  type Monitor,
} from "../../../sdk/system/monitors.ts";
import { scaleStep, stepScale } from "./scale-keys.ts";

const key = (of: Partial<KeyInput>) =>
  ({ kind: "down", key: "", code: "", ctrl: true, alt: true, ...of }) as KeyInput;

test("plus and minus, shifted or on the keypad, with Ctrl and Alt alone", () => {
  expect(scaleStep(key({ key: "=" }))).toBe(1);
  expect(scaleStep(key({ key: "+", shift: true }))).toBe(1);
  expect(scaleStep(key({ code: "NumpadSubtract" }))).toBe(-1);
  for (const other of [{ alt: false }, { meta: true }, { kind: "up" }, { repeat: true }] as const)
    expect(scaleStep(key({ key: "-", ...other }))).toBe(0);
});

test("the monitor under the pointer goes one scale up or down", () => {
  const data = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (name) => data.get(name) ?? null,
    set: (name, value) => void data.set(name, value),
    delete: (name) => void data.delete(name),
    clear: () => {
      data.clear();
    },
    entries: () => [...data],
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  const mode = { width: 1920, height: 1080, refresh: 60_000 };
  const monitor = (name: string, x: number, scale: number): Monitor => ({
    name,
    label: name,
    enabled: true,
    modes: [mode],
    mode,
    rotation: 0,
    scale,
    x,
    y: 0,
    width: 1920 / scale,
    height: 1080 / scale,
  });
  publishMonitors([monitor("A", 0, 1), monitor("B", 1920, 2)]);
  const scales = () => ["A", "B"].map((name) => monitorChoices()[name]?.scale);
  stepScale(1, { x: 5, y: 5 });
  expect(scales()).toEqual([1.25, 2]);
  stepScale(-1, { x: 1930, y: 5 });
  expect(scales()).toEqual([1, 1.5]);
  // While another change is tried they go back on it, and do no more.
  const before = monitorChoices();
  setMonitorTrial(before);
  setMonitorChoices({ A: { rotation: 90 } });
  stepScale(1, { x: 5, y: 5 });
  expect(monitorChoices()).toEqual(before);
  expect(isMonitorTrial()).toBe(false);
  // There is no smaller one.
  data.delete("yore.monitors.chosen");
  stepScale(-1, { x: 5, y: 5 });
  expect(scales()).toEqual([undefined, undefined]);
  release();
});
