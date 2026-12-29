import { expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../platform/storage-host.ts";
import {
  besideMonitor,
  changeMonitor,
  monitorChoices,
  monitorScales,
  monitors,
  publishMonitors,
  setMonitorChoices,
  setMonitorTrial,
  watchMonitorTrials,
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
  rotation: 0,
});
const laptop = monitor("eDP-1", 0, 1440, 900);
const desk = monitor("DP-1", 1440, 1024, 768);

test("a monitor beside one that changes scale moves to touch it still", () => {
  const next = changeMonitor([laptop, desk], {}, "eDP-1", { scale: 2 });
  expect(next["eDP-1"]).toMatchObject({ scale: 2, x: 0, y: 0 });
  expect(next["DP-1"]).toMatchObject({ x: 720, y: 0, scale: 1 });
});

test("a monitor goes to the side it is given and stays there", () => {
  const left = changeMonitor([laptop, desk], {}, "DP-1", {
    at: besideMonitor(desk, laptop, "left"),
  });
  expect(left["DP-1"]).toMatchObject({ x: -1024, y: 0 });
  // The desktop starts at 0, 0, so it reports them so.
  const main = { ...laptop, x: 1024 };
  const side = { ...desk, x: 0 };
  expect(changeMonitor([main, side], left, "DP-1", { scale: 2 })["DP-1"]).toMatchObject({
    x: -512,
  });
  expect(
    changeMonitor([laptop, desk], {}, "DP-1", { at: besideMonitor(desk, laptop, "below") })["DP-1"],
  ).toMatchObject({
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

test("a monitor on its side is as wide as it was high, and the next one touches it", () => {
  const next = changeMonitor([laptop, desk], {}, "eDP-1", { rotation: 90, scale: 1.25 });
  expect(next["eDP-1"]).toMatchObject({ width: 1440, height: 900, rotation: 90 });
  expect(next["DP-1"]).toMatchObject({ x: 720, y: 0 });
});

test("a monitor dropped anywhere is put where it touches another", () => {
  const drop = (x: number, y: number) =>
    changeMonitor([laptop, desk], {}, "DP-1", { at: { x, y } })["DP-1"];
  // Nearly level with the main one's top, over it, and far off below.
  expect(drop(1500, 40)).toMatchObject({ x: 1440, y: 0 });
  expect(drop(300, -700)).toMatchObject({ x: 416, y: -768 });
  expect(drop(-100, 3000)).toMatchObject({ x: 0, y: 900 });
  expect(drop(1500, 400)).toMatchObject({ x: 1440, y: 400 });
  // The main one itself, over to the other's right.
  const moved = changeMonitor([laptop, desk], {}, "eDP-1", { at: { x: 2500, y: 10 } });
  expect(moved["eDP-1"]).toMatchObject({ x: 0, y: 0 });
  expect(moved["DP-1"]).toMatchObject({ x: -1024, y: 0 });
});

test("three in a row stay in a row when the middle one shrinks", () => {
  const far = monitor("DP-2", 2464, 800, 600);
  const next = changeMonitor([laptop, desk, far], {}, "DP-1", { scale: 2 });
  expect(next["DP-1"]).toMatchObject({ x: 1440, y: 0 });
  expect(next["DP-2"]).toMatchObject({ x: 1952, y: 0 });
});

test("another main monitor leaves them where they are", () => {
  const away = { "HDMI-1": { main: true } };
  const next = changeMonitor([laptop, desk], away, "DP-1", { main: true });
  expect(next["DP-1"]).toMatchObject({ x: 0, y: 0, main: true });
  expect(next["eDP-1"]).toMatchObject({ x: -1440, y: 0 });
  expect([next["eDP-1"]?.main, next["HDMI-1"]?.main]).toEqual([undefined, false]);
  // It stays the main one whatever changes next.
  const list = [{ ...desk }, { ...laptop, x: 0 }];
  expect(changeMonitor(list, next, "DP-1", { scale: 2 })["DP-1"]).toMatchObject({ main: true });
});

test("large scales are offered where there is room for them", () => {
  const small = { ...monitor("DSI-1", 0, 720, 1280), scale: 1.75 };
  expect(monitorScales(small)).toEqual([1, 1.25, 1.5, 1.75, 2]);
  expect(monitorScales(monitor("DP-1", 0, 3840, 2160)).at(-1)).toBe(3);
});

test("a trial nobody ends is gone back on, one from an earlier desktop at once", async () => {
  const data = new Map<string, string>();
  const heard = new Set<(change: { key: string | null }) => void>();
  const tell = (key: string) => {
    for (const listener of heard) listener({ key });
  };
  const local: KeyValueStorage = {
    get: (key) => data.get(key) ?? null,
    set(key, value) {
      data.set(key, value);
      tell(key);
    },
    delete(key) {
      data.delete(key);
      tell(key);
    },
    clear() {
      data.clear();
    },
    entries: () => [...data],
  };
  const release = bindStorageHost({
    local,
    session: local,
    onLocalChange(listener) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
  });
  const before = { "DP-1": { scale: 1 } };
  const tried = { "DP-1": { scale: 3 } };
  setMonitorTrial(before);
  setMonitorChoices(tried);
  const stop = watchMonitorTrials(5);
  expect(monitorChoices()).toEqual(before);
  setMonitorTrial(before);
  setMonitorChoices(tried);
  setMonitorTrial(null);
  await Bun.sleep(15);
  expect(monitorChoices()).toEqual(tried);
  setMonitorTrial(before);
  await Bun.sleep(15);
  expect(monitorChoices()).toEqual(before);
  stop();
  release();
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
  setMonitorChoices({ "DP-1": { scale: 1.25, enabled: true, rotation: 270 } });
  expect(monitorChoices()).toEqual({ "DP-1": { scale: 1.25, enabled: true, rotation: 270 } });
  data.set("yore.monitors.connected", '[{"name":3},null]');
  data.set("yore.monitors.chosen", '{"DP-1":{"scale":"big","x":4,"rotation":45},"DP-2":1}');
  expect(monitors()).toEqual([]);
  expect(monitorChoices()).toEqual({ "DP-1": { x: 4 } });
  release();
});
