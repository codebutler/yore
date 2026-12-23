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
import * as time from "../std/time.ts";
import { storage } from "./prefs/app-state.ts";

export interface MonitorMode {
  readonly width: number;
  readonly height: number;
  /** In millihertz. */
  readonly refresh: number;
}

/** Clockwise, in degrees. */
export type MonitorRotation = 0 | 90 | 180 | 270;
export const MONITOR_ROTATIONS: readonly MonitorRotation[] = [0, 90, 180, 270];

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
  /** How far its picture is turned on it. */
  readonly rotation: MonitorRotation;
  /** The graphics cannot turn it. */
  readonly cannotTurn?: boolean;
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
  readonly rotation?: MonitorRotation;
  readonly main?: boolean;
}

export type MonitorChoices = Readonly<Record<string, MonitorChoice>>;

/** Where a monitor is against another one. */
export type MonitorSide = "left" | "right" | "above" | "below";

const CONNECTED = systemPreference("yore.monitors.connected");
const CHOSEN = systemPreference("yore.monitors.chosen");
const TRIED = systemPreference("yore.monitors.tried");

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
  return isRecord(value) ? readChoices(value) : {};
}

function readChoices(value: Record<string, unknown>): MonitorChoices {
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

/** Says that the choices made next are only tried: `before` is what they go
 *  back to. Null: they are kept, or gone back on. */
export function setMonitorTrial(before: MonitorChoices | null): void {
  // Another one is heard of though it goes back to the same.
  if (before) storage.set(TRIED, JSON.stringify({ before, began: time.now() }));
  else storage.remove(TRIED);
}

/** Whether a change is being tried now. */
export function isMonitorTrial(): boolean {
  return storage.get(TRIED) !== null;
}

/** Hears a trial begin or end, whoever ended it. */
export function onMonitorTrialChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(TRIED, fn);
}

/** Goes back on what is tried now; false when nothing is. */
export function endMonitorTrial(): boolean {
  if (!isMonitorTrial()) return false;
  const trial = parsed(TRIED);
  if (isRecord(trial) && isRecord(trial["before"])) setMonitorChoices(readChoices(trial["before"]));
  setMonitorTrial(null);
  return true;
}

/** The desktop's: goes back on a trial nobody ended, `limitMs` after it began.
 *  Whoever began one asks the user and ends it; but a program can end before
 *  that, and so can the computer, when it shows nothing. */
export function watchMonitorTrials(limitMs: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One from before the desktop began has nobody left to end it.
  endMonitorTrial();
  let watched: string | null = null;
  const unhear = onLocalStorageKeyChange(TRIED, () => {
    const trial = storage.get(TRIED);
    if (trial === watched) return;
    watched = trial;
    clearTimeout(timer);
    if (trial !== null) timer = setTimeout(endMonitorTrial, limitMs);
  });
  return () => {
    clearTimeout(timer);
    unhear();
  };
}

/** One change of a monitor's settings. */
export interface MonitorChange {
  readonly enabled?: boolean;
  readonly mode?: MonitorMode;
  readonly scale?: number;
  readonly rotation?: MonitorRotation;
  /** Makes it the main one: the taskbar and the desktop icons are on it. */
  readonly main?: true;
  /** Where it is, near enough: it is put where it touches another one. */
  readonly at?: { readonly x: number; readonly y: number };
}

/** The scales to choose from: the larger ones only where a desktop still has
 *  room. The one it has is always among them. */
export function monitorScales(monitor: Monitor): readonly number[] {
  const { mode, scale } = monitor;
  const short = Math.min(mode?.width ?? 0, mode?.height ?? 0);
  const all = [1, 1.25, 1.5, 2, 2.5, 3].filter((each) => each <= 2 || short / each >= 720);
  return all.includes(scale) ? all : [...all, scale].sort((a, b) => a - b);
}

/** Where a monitor is when it is put beside another one, their tops or left
 *  edges in line. */
export function besideMonitor(
  monitor: Monitor,
  other: Monitor,
  side: MonitorSide,
): { x: number; y: number } {
  return {
    x: other.x + (side === "left" ? -monitor.width : side === "right" ? other.width : 0),
    y: other.y + (side === "above" ? -monitor.height : side === "below" ? other.height : 0),
  };
}

function sideOf(monitor: Area, main: Area): MonitorSide {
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
    const rotation = change.rotation ?? monitor.rotation;
    return { ...monitor, enabled, mode, rotation, scale: change.scale ?? (monitor.scale || 1) };
  });
  // Another one is the main one from now on, whether it is connected or not.
  const result: Record<string, MonitorChoice> = change.main
    ? Object.fromEntries(
        Object.entries(choices).map(([each, choice]) => [each, { ...choice, main: false }]),
      )
    : { ...choices };
  const lit = next.filter((monitor) => monitor.enabled && monitor.mode);
  for (const monitor of next)
    if (!lit.includes(monitor)) result[monitor.name] = { ...result[monitor.name], enabled: false };
  const main = (change.main && lit.find((monitor) => monitor.name === name)) || lit[0];
  if (!main) return result;
  // The rest go by where they were against the main one there is now, if that
  // was on.
  const before = list.find((monitor) => monitor.name === main.name && monitor.enabled);
  const placed: Area[] = [];
  const put = (monitor: Monitor, area: Area) => {
    const { width, height, refresh } = monitor.mode ?? { width: 0, height: 0, refresh: 0 };
    const { scale, rotation } = monitor;
    placed.push(area);
    const { x, y } = area;
    result[monitor.name] = {
      enabled: true,
      width,
      height,
      refresh,
      scale,
      rotation,
      x,
      y,
      ...(monitor === main && (change.main ?? choices[monitor.name]?.main) ? { main: true } : {}),
    };
  };
  const first = { x: 0, y: 0, ...monitorSize(main) };
  put(main, first);
  for (const monitor of lit) {
    if (monitor === main) continue;
    const size = monitorSize(monitor);
    const old = list.find((each) => each.name === monitor.name);
    const mine = monitor.name === name;
    const beside = (side: MonitorSide, along: number): Area => ({
      x: side === "left" ? -size.width : side === "right" ? first.width : along,
      y: side === "above" ? -size.height : side === "below" ? first.height : along,
      ...size,
    });
    let wanted: Area;
    // Where the main one goes, it goes from under the others.
    const origin = main.name === name && change.at ? change.at : null;
    if (mine && change.at)
      wanted = { x: change.at.x - (before?.x ?? 0), y: change.at.y - (before?.y ?? 0), ...size };
    else if (origin && old?.enabled) wanted = { ...old, x: old.x - origin.x, y: old.y - origin.y };
    else if (old?.enabled && before) {
      const side = sideOf(old, before);
      // One further out stays further out.
      const away = {
        left: { x: old.x + old.width - before.x, y: 0 },
        right: { x: old.x - before.x - before.width, y: 0 },
        above: { x: 0, y: old.y + old.height - before.y },
        below: { x: 0, y: old.y - before.y - before.height },
      }[side];
      const across = side === "left" || side === "right";
      const next_ = beside(side, across ? old.y - before.y : old.x - before.x);
      wanted = { ...next_, x: next_.x + away.x, y: next_.y + away.y };
    } else wanted = beside("right", 0);
    put(monitor, touching(placed, wanted));
  }
  return result;
}

/** A place in the desktop's own pixels. */
interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The place nearest to `wanted` where it touches one of `others`, along a
 *  good part of its edge, and covers none. Edges that nearly line up do. */
export function touching(others: readonly Area[], wanted: Area): Area {
  const { width, height } = wanted;
  const along = (at: number, size: number, from: number, length: number) => {
    const hold = Math.min(size, length) / 4;
    const kept = Math.min(Math.max(at, from - size + hold), from + length - hold);
    const even = [from, from + length - size].find((edge) => Math.abs(edge - kept) <= hold / 2);
    return Math.round(even ?? kept);
  };
  const places = others.flatMap((other) => {
    const x = along(wanted.x, width, other.x, other.width);
    const y = along(wanted.y, height, other.y, other.height);
    return [
      { x: other.x - width, y, width, height },
      { x: other.x + other.width, y, width, height },
      { x, y: other.y - height, width, height },
      { x, y: other.y + other.height, width, height },
    ];
  });
  const covers = (a: Area, b: Area) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const far = (a: Area) => Math.hypot(a.x - wanted.x, a.y - wanted.y);
  return places
    .filter((place) => !others.some((other) => covers(place, other)))
    .reduce((best, place) => (far(place) < far(best) ? place : best), {
      ...wanted,
      x: Infinity,
    });
}

/** A monitor's size in the desktop's own pixels, with what was chosen for it. */
function monitorSize({ mode, scale, rotation }: Monitor): { width: number; height: number } {
  // As the desktop counts them: the whole of the monitor is covered.
  const size = (pixels = 0) => Math.ceil(pixels / scale - 1e-6);
  const [width, height] = [size(mode?.width), size(mode?.height)];
  return rotation % 180 ? { width: height, height: width } : { width, height };
}

function parsed(key: string): unknown {
  try {
    return JSON.parse(storage.get(key) ?? "null");
  } catch {
    return null;
  }
}

const readRotation = (value: unknown) => MONITOR_ROTATIONS.find((each) => each === value);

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
    rotation: readRotation(value["rotation"]) ?? 0,
    ...(value["cannotTurn"] === true ? { cannotTurn: true } : {}),
  };
}

function readChoice(value: Record<string, unknown>): MonitorChoice {
  const numbers = ["width", "height", "refresh", "x", "y", "scale"] as const;
  const choice: { -readonly [K in keyof MonitorChoice]: MonitorChoice[K] } = {};
  for (const key of ["enabled", "main"] as const) {
    const said = value[key];
    if (typeof said === "boolean") choice[key] = said;
  }
  const rotation = readRotation(value["rotation"]);
  if (rotation !== undefined) choice.rotation = rotation;
  for (const key of numbers) {
    const number = value[key];
    if (isNumber(number)) choice[key] = number;
  }
  return choice;
}
