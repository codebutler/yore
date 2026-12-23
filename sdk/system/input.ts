// What the computer's keyboards type and how its mice and touchpads behave,
// where the desktop drives them itself (the Linux desktop). Settings ▸
// Keyboard and Settings ▸ Mouse & Touchpad write what the user chose, the
// desktop follows it and publishes what is in use; all of it is system
// preferences, which every program shares. In a browser, or on a Mac, the
// keyboard is someone else's: nothing is published.
//
// TypeScript only, like the settings it is for: no Wren service.

import { systemPreference } from "../platform/system-preferences.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { isRecord } from "../std/record.ts";
import { storage } from "./prefs/app-state.ts";

/** A keyboard layout by xkb's names: `de` and `nodeadkeys` (none is ""). */
export interface KeyboardLayoutId {
  readonly layout: string;
  readonly variant: string;
}

export interface KeyboardSettings {
  /** Those the user switches between, at most `MOST_LAYOUTS`; with none it is
   *  the computer's own. */
  readonly layouts: readonly KeyboardLayoutId[];
  /** Milliseconds before a held key repeats. */
  readonly delay: number;
  /** How often a second it does then; 0 for never. */
  readonly rate: number;
}

/** What the keyboards type by now. */
export interface KeyboardInUse {
  readonly layouts: readonly (KeyboardLayoutId & { readonly name: string })[];
  /** Which of them, from 0. */
  readonly active: number;
}

export interface Pointing {
  /** From -1, the slowest, to 1. */
  readonly speed: number;
  /** The page follows the fingers, not the wheel. */
  readonly natural: boolean;
}

export interface PointerSettings {
  readonly mouse: Pointing;
  readonly touchpad: Pointing;
  /** The main button is the right one. */
  readonly leftHanded: boolean;
  /** A touchpad clicks when it is tapped. */
  readonly tap: boolean;
  /** A touchpad is still while a key is typed. */
  readonly pauseWhileTyping: boolean;
}

/** What xkb has room for. */
export const MOST_LAYOUTS = 4;

const KEYBOARD = systemPreference("yore.keyboard");
const IN_USE = systemPreference("yore.keyboard.now");
const ACTIVE = systemPreference("yore.keyboard.active");
const POINTER = systemPreference("yore.pointer");

const KEYBOARD_DEFAULTS: KeyboardSettings = { layouts: [], delay: 400, rate: 30 };
const POINTER_DEFAULTS: PointerSettings = {
  mouse: { speed: 0, natural: false },
  touchpad: { speed: 0, natural: true },
  leftHanded: false,
  tap: true,
  pauseWhileTyping: true,
};

function kept(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(storage.get(key) ?? "null");
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

const within = (value: unknown, low: number, high: number, otherwise: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : otherwise;
const flag = (value: unknown, otherwise: boolean) =>
  typeof value === "boolean" ? value : otherwise;

function readLayouts<Layout extends KeyboardLayoutId>(
  value: unknown,
  more: (each: Record<string, unknown>, id: KeyboardLayoutId) => Layout,
): readonly Layout[] {
  const list: readonly unknown[] = Array.isArray(value) ? value : [];
  return list
    .flatMap((each) => {
      if (!isRecord(each) || typeof each["layout"] !== "string" || !each["layout"]) return [];
      const variant = typeof each["variant"] === "string" ? each["variant"] : "";
      return [more(each, { layout: each["layout"], variant })];
    })
    .slice(0, MOST_LAYOUTS);
}

export function keyboardSettings(): KeyboardSettings {
  const { layouts, delay, rate } = kept(KEYBOARD);
  return {
    layouts: readLayouts(layouts, (_, id) => id),
    delay: within(delay, 100, 2000, KEYBOARD_DEFAULTS.delay),
    rate: within(rate, 0, 100, KEYBOARD_DEFAULTS.rate),
  };
}

export function setKeyboardSettings(change: Partial<KeyboardSettings>): void {
  storage.set(KEYBOARD, JSON.stringify({ ...keyboardSettings(), ...change }));
}

/** The desktop's: hears the user's choice change. */
export function onKeyboardSettingsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(KEYBOARD, fn);
}

/** What the keyboards type by; null where they are not the desktop's. */
export function keyboardInUse(): KeyboardInUse | null {
  const { layouts, active } = kept(IN_USE);
  const list = readLayouts(layouts, (each, id) => ({
    ...id,
    name: typeof each["name"] === "string" ? each["name"] : id.layout,
  }));
  if (!list.length) return null;
  return { layouts: list, active: within(active, 0, list.length - 1, 0) };
}

export function onKeyboardInUseChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(IN_USE, fn);
}

/** The desktop's: says what is in use now; null when it no longer says. */
export function publishKeyboard(now: KeyboardInUse | null): void {
  const text = now && JSON.stringify(now);
  if (storage.get(IN_USE) === text) return;
  if (text === null) storage.remove(IN_USE);
  else storage.set(IN_USE, text);
}

/** The layout last switched to: the one a session begins with. */
export function activeLayout(): KeyboardLayoutId | null {
  return readLayouts([kept(ACTIVE)], (_, id) => id)[0] ?? null;
}

/** Types by another of the layouts in use from now on. */
export function useLayout({ layout, variant }: KeyboardLayoutId): void {
  storage.set(ACTIVE, JSON.stringify({ layout, variant }));
}

/** The desktop's: hears another one asked for. */
export function onActiveLayoutChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(ACTIVE, fn);
}

function readPointing(value: unknown, otherwise: Pointing): Pointing {
  const { speed, natural } = isRecord(value) ? value : {};
  return {
    speed: within(speed, -1, 1, otherwise.speed),
    natural: flag(natural, otherwise.natural),
  };
}

export function pointerSettings(): PointerSettings {
  const { mouse, touchpad, leftHanded, tap, pauseWhileTyping } = kept(POINTER);
  return {
    mouse: readPointing(mouse, POINTER_DEFAULTS.mouse),
    touchpad: readPointing(touchpad, POINTER_DEFAULTS.touchpad),
    leftHanded: flag(leftHanded, POINTER_DEFAULTS.leftHanded),
    tap: flag(tap, POINTER_DEFAULTS.tap),
    pauseWhileTyping: flag(pauseWhileTyping, POINTER_DEFAULTS.pauseWhileTyping),
  };
}

export function setPointerSettings(change: Partial<PointerSettings>): void {
  storage.set(POINTER, JSON.stringify({ ...pointerSettings(), ...change }));
}

/** The desktop's: hears the user's choice change. */
export function onPointerSettingsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(POINTER, fn);
}
