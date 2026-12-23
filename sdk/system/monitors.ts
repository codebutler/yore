// The computer's monitors, where the desktop drives them itself (the Linux
// desktop). The desktop publishes what is connected and lays out what the
// user chose; the display settings, a program of its own, reads the one and
// writes the other. Both are system preferences, which every program shares.
// In a browser, or on a Mac, the monitors are someone else's: the list is
// empty.
//
// TypeScript only, like the settings it is for: no Wren service.

import { systemPreference } from "../platform/system-preferences.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { isRecord } from "../std/record.ts";
import { storage } from "./prefs/app-state.ts";

export interface MonitorMode {
  readonly width: number;
  readonly height: number;
  /** In millihertz. */
  readonly refresh: number;
}

/** A connected monitor. */
export interface Monitor {
  /** Its connector (`eDP-1`), which its settings are kept under. */
  readonly name: string;
  /** What to call it: its make and model, or its connector. */
  readonly label: string;
  readonly enabled: boolean;
  readonly modes: readonly MonitorMode[];
  /** What it shows now (null: it is off). */
  readonly mode: MonitorMode | null;
  /** Its place in the desktop, in the desktop's own pixels. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** What the user chose for a monitor; what is left out the desktop chooses. */
export interface MonitorChoice {
  readonly enabled?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly refresh?: number;
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
}

export type MonitorChoices = Readonly<Record<string, MonitorChoice>>;

/** Where a monitor sits against another one. */
export type MonitorSide = "left" | "right" | "above" | "below";

const CONNECTED = systemPreference("yore.monitors.connected");
const CHOSEN = systemPreference("yore.monitors.chosen");

/** The connected monitors, the main one (the taskbar's) first among those
 *  that are on. None where the desktop does not drive them. */
export function monitors(): readonly Monitor[] {
  const list = parsed(CONNECTED);
  return Array.isArray(list) ? list.flatMap((value) => readMonitor(value) ?? []) : [];
}

/** Hears a monitor plugged in, unplugged or changed. */
export function onMonitorsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(CONNECTED, fn);
}

/** The desktop's: says what is connected now. */
export function publishMonitors(list: readonly Monitor[]): void {
  const text = JSON.stringify(list);
  if (storage.get(CONNECTED) !== text) storage.set(CONNECTED, text);
}

/** What the user chose, monitors that are not connected now included. */
export function monitorChoices(): MonitorChoices {
  const value = parsed(CHOSEN);
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, choice]) =>
      isRecord(choice) ? [[name, readChoice(choice)]] : [],
    ),
  );
}

/** Lays the monitors out so, now and whenever they are connected. */
export function setMonitorChoices(choices: MonitorChoices): void {
  storage.set(CHOSEN, JSON.stringify(choices));
}

/** The desktop's: hears the user's choices change. */
export function onMonitorChoicesChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(CHOSEN, fn);
}

/** One change of a monitor's settings. */
export interface MonitorChange {
  readonly enabled?: boolean;
  readonly mode?: MonitorMode;
  readonly scale?: number;
  /** Which side of the main monitor it is on. */
  readonly side?: MonitorSide;
}

/** Which side of `main` a monitor is on. */
export function sideOf(monitor: Monitor, main: Monitor): MonitorSide {
  if (monitor.x + monitor.width <= main.x) return "left";
  if (monitor.y + monitor.height <= main.y) return "above";
  if (monitor.y >= main.y + main.height) return "below";
  return "right";
}

/** The choices that make one change. Every monitor that is on gets a place, so
 *  that they still touch when one of them changes size: a pointer cannot cross
 *  a gap. */
export function changeMonitor(
  list: readonly Monitor[],
  choices: MonitorChoices,
  name: string,
  change: MonitorChange,
): MonitorChoices {
  const next = list.map((monitor) => {
    if (monitor.name !== name) return monitor;
    const enabled = change.enabled ?? monitor.enabled;
    const mode = change.mode ?? monitor.mode ?? monitor.modes[0] ?? null;
    return { ...monitor, enabled, mode, scale: change.scale ?? (monitor.scale || 1) };
  });
  const result: Record<string, MonitorChoice> = { ...choices };
  const lit = next.filter((monitor) => monitor.enabled && monitor.mode);
  for (const monitor of next)
    if (!lit.includes(monitor)) result[monitor.name] = { ...choices[monitor.name], enabled: false };
  const [main, ...others] = lit;
  if (!main) return result;
  const before = list.find((monitor) => monitor.enabled);
  // How far the monitors on each side reach already.
  const reach = { left: 0, right: size(main).width, above: 0, below: size(main).height };
  const put = (monitor: Monitor, x: number, y: number) => {
    const { width, height, refresh } = monitor.mode ?? { width: 0, height: 0, refresh: 0 };
    const { scale } = monitor;
    result[monitor.name] = { enabled: true, width, height, refresh, scale, x, y };
  };
  put(main, 0, 0);
  for (const monitor of others) {
    const old = list.find((each) => each.name === monitor.name);
    const side =
      (monitor.name === name ? change.side : undefined) ??
      (old?.enabled && before && old !== before ? sideOf(old, before) : "right");
    const { width, height } = size(monitor);
    if (side === "left") put(monitor, (reach.left -= width), 0);
    else if (side === "above") put(monitor, 0, (reach.above -= height));
    else if (side === "below") {
      put(monitor, 0, reach.below);
      reach.below += height;
    } else {
      put(monitor, reach.right, 0);
      reach.right += width;
    }
  }
  return result;
}

/** A monitor's size in the desktop's own pixels. */
function size({ mode, scale }: Monitor): { width: number; height: number } {
  return {
    width: Math.round((mode?.width ?? 0) / scale),
    height: Math.round((mode?.height ?? 0) / scale),
  };
}

function parsed(key: string): unknown {
  try {
    return JSON.parse(storage.get(key) ?? "null");
  } catch {
    return null;
  }
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function readMode(value: unknown): MonitorMode | null {
  if (!isRecord(value)) return null;
  const { width, height, refresh } = value;
  return isNumber(width) && isNumber(height) && isNumber(refresh)
    ? { width, height, refresh }
    : null;
}

function readMonitor(value: unknown): Monitor | null {
  if (!isRecord(value)) return null;
  const { name, label, enabled, modes, mode, x, y, width, height, scale } = value;
  if (typeof name !== "string" || typeof label !== "string" || !Array.isArray(modes)) return null;
  if (!isNumber(x) || !isNumber(y) || !isNumber(width) || !isNumber(height)) return null;
  return {
    name,
    label,
    enabled: enabled === true,
    modes: modes.flatMap((each) => readMode(each) ?? []),
    mode: readMode(mode),
    x,
    y,
    width,
    height,
    scale: isNumber(scale) && scale > 0 ? scale : 1,
  };
}

function readChoice(value: Record<string, unknown>): MonitorChoice {
  const numbers = ["width", "height", "refresh", "x", "y", "scale"] as const;
  const choice: { -readonly [K in keyof MonitorChoice]: MonitorChoice[K] } = {};
  if (typeof value["enabled"] === "boolean") choice.enabled = value["enabled"];
  for (const key of numbers) {
    const number = value[key];
    if (isNumber(number)) choice[key] = number;
  }
  return choice;
}
