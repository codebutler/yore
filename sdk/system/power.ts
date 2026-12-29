// What the computer does when nobody is at it, where the desktop runs the
// computer itself (the Linux desktop): when the screen goes off, and when a
// computer on its battery goes to sleep. Settings ▸ Power writes it, the
// desktop follows it; both are system preferences, which every program
// shares. In a browser, or on a Mac, nothing reads it.
//
// TypeScript only, like the settings it is for: no Wren service.

import { systemPreference } from "../platform/system-preferences.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { isRecord } from "../std/record.ts";
import { storage } from "./prefs/app-state.ts";

export interface PowerSettings {
  /** Seconds without the user before the screen goes off; null for never. */
  readonly screenOffSec: number | null;
  /** Seconds without the user before a computer that runs on its battery goes
   *  to sleep; null for never. */
  readonly batterySleepSec: number | null;
}

const KEY = systemPreference("yore.power");
const DEFAULTS: PowerSettings = { screenOffSec: 600, batterySleepSec: null };

const seconds = (value: unknown, otherwise: number | null): number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value > 0)
    ? value
    : otherwise;

export function powerSettings(): PowerSettings {
  let kept: unknown;
  try {
    kept = JSON.parse(storage.get(KEY) ?? "null");
  } catch {
    kept = null;
  }
  if (!isRecord(kept)) return DEFAULTS;
  return {
    screenOffSec: seconds(kept["screenOffSec"], DEFAULTS.screenOffSec),
    batterySleepSec: seconds(kept["batterySleepSec"], DEFAULTS.batterySleepSec),
  };
}

export function setPowerSettings(change: Partial<PowerSettings>): void {
  storage.set(KEY, JSON.stringify({ ...powerSettings(), ...change }));
}

/** Hears them changed, by this program or another. */
export function onPowerSettingsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(KEY, fn);
}
