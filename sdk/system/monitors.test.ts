import { expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../platform/storage-host.ts";
import {
  changeMonitor,
  monitorChoices,
  monitors,
  publishMonitors,
  setMonitorChoices,
  sideOf,
  type Monitor,
} from "./monitors.ts";

const mode = (width: number, height: number) => ({ width, height, refresh: 60_000 });
const monitor = (name: string, x: number, width: number, height: number): Monitor => ({
  name,
  label: name,
  enabled: true,
  modes: [mode(width, height)],
  mode: mode(width, height),
  x,
  y: 0,
  width,
  height,
  scale: 1,
});
const laptop = monitor("eDP-1", 0, 1440, 900);
const desk = monitor("DP-1", 1440, 1024, 768);

test("a monitor beside one that changes scale moves to touch it still", () => {
  const next = changeMonitor([laptop, desk], {}, "eDP-1", { scale: 2 });
  expect(next["eDP-1"]).toMatchObject({ scale: 2, x: 0, y: 0 });
  expect(next["DP-1"]).toMatchObject({ x: 720, y: 0, scale: 1 });
});

test("a monitor goes to the side it is given and stays there", () => {
  const left = changeMonitor([laptop, desk], {}, "DP-1", { side: "left" });
  expect(left["DP-1"]).toMatchObject({ x: -1024, y: 0 });
  // The desktop starts at 0, 0, so it reports them so.
  const main = { ...laptop, x: 1024 };
  const side = { ...desk, x: 0 };
  expect(sideOf(side, main)).toBe("left");
  expect(changeMonitor([main, side], left, "DP-1", { scale: 2 })["DP-1"]).toMatchObject({
    x: -512,
  });
  expect(changeMonitor([laptop, desk], {}, "DP-1", { side: "below" })["DP-1"]).toMatchObject({
    x: 0,
    y: 900,
  });
});

test("turning monitors off and on, and those not connected now", () => {
  const away = { "HDMI-1": { scale: 1.5 } };
  const off = changeMonitor([laptop, desk], away, "eDP-1", { enabled: false });
  expect(off).toMatchObject({ ...away, "eDP-1": { enabled: false }, "DP-1": { x: 0, y: 0 } });
  const dark: Monitor = { ...laptop, enabled: false, mode: null, x: 0, width: 0, height: 0 };
  const on = changeMonitor([dark, { ...desk, x: 0 }], off, "eDP-1", { enabled: true });
  expect(on["eDP-1"]).toMatchObject({ enabled: true, width: 1440, height: 900, x: 0 });
  expect(on["DP-1"]).toMatchObject({ x: 1440 });
});

test("what is stored is read back, and nothing that is not a monitor", () => {
  const data = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => void data.set(key, value),
    delete: (key) => void data.delete(key),
    clear: () => {
      data.clear();
    },
    entries: (prefix = "") => [...data].filter(([key]) => key.startsWith(prefix)),
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  expect(monitors()).toEqual([]);
  publishMonitors([laptop, desk]);
  expect(monitors()).toEqual([laptop, desk]);
  setMonitorChoices({ "DP-1": { scale: 1.25, enabled: true } });
  expect(monitorChoices()).toEqual({ "DP-1": { scale: 1.25, enabled: true } });
  data.set("yore.monitors.connected", '[{"name":3},null]');
  data.set("yore.monitors.chosen", '{"DP-1":{"scale":"big","x":4},"DP-2":1}');
  expect(monitors()).toEqual([]);
  expect(monitorChoices()).toEqual({ "DP-1": { x: 4 } });
  release();
});
