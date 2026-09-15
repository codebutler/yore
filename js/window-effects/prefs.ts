// Desktop-effect toggles.
//
// The Compiz-era extras (wobbly drag/resize, a close-window dissolve, genie
// minimize, desktop cube) are on by default wherever the html-in-canvas hosts
// are live, and off everywhere else — they need a window texture, which only
// the permanent hosts can give us. The Appearance panel (`settings-display`)
// is the control panel; the console knob still works too:
//
//     yoreFx.set("wobbly", false)   // persists across reloads
//     yoreFx.get("genie")           // → true
//     yoreFx.setClose("snap")       // "none" | "burn" | "snap"
//     yoreFx.list()                 // → { wobbly, genie, cube, close }
//
// The close effect is a CHOICE, not a toggle — burn and snap are mutually
// exclusive looks for the same moment — so it has its own key. Kept DOM-light
// so it imports clean under `bun test`.

import { setDevHook } from "../../sdk/platform/dev-hooks.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";
import type { WindowCloseEffect } from "../../sdk/platform/renderer/window-effects-contract.ts";

export type FxName = "wobbly" | "genie" | "cube";
export type CloseEffect = "none" | WindowCloseEffect;

const KEY_PREFIX = "yore.fx.";
const NAMES: FxName[] = ["wobbly", "genie", "cube"];

const CLOSE_KEY = "yore.fx.close";
/** Pre-choice boolean; `"0"` meant the user turned the fire off. */
const LEGACY_BURN_KEY = "yore.fx.burn";
export const CLOSE_EFFECTS: readonly CloseEffect[] = ["burn", "snap", "none"];

const overrides = new Map<FxName, boolean>();

function load(name: FxName): boolean {
  const cached = overrides.get(name);
  if (cached !== undefined) return cached;
  const on = readLocalStorage(KEY_PREFIX + name) !== "0";
  overrides.set(name, on);
  return on;
}

export function fxEnabled(name: FxName): boolean {
  return load(name);
}

export function setFxEnabled(name: FxName, on: boolean): boolean {
  const v = !!on;
  overrides.set(name, v);
  writeLocalStorage(KEY_PREFIX + name, v ? "1" : "0");
  return v;
}

function isCloseEffect(v: unknown): v is CloseEffect {
  return CLOSE_EFFECTS.includes(v as CloseEffect);
}

/**
 * Which dissolve plays when a window closes. Reads storage each time (a
 * close is rare and the read is trivial) so the panel, the console and
 * another tab always agree. Migrates the old `yore.fx.burn` boolean: a user
 * who had switched the fire off stays on `none` rather than getting it back.
 */
export function closeEffect(): CloseEffect {
  const raw = readLocalStorage(CLOSE_KEY);
  if (isCloseEffect(raw)) return raw;
  return readLocalStorage(LEGACY_BURN_KEY) === "0" ? "none" : "burn";
}

export function setCloseEffect(style: CloseEffect): CloseEffect {
  const v = isCloseEffect(style) ? style : "burn";
  writeLocalStorage(CLOSE_KEY, v);
  return v;
}

export function fxList(): Record<FxName, boolean> & { close: CloseEffect } {
  const out = {} as Record<FxName, boolean> & { close: CloseEffect };
  for (const n of NAMES) out[n] = fxEnabled(n);
  out.close = closeEffect();
  return out;
}

setDevHook("yoreFx", {
  get: fxEnabled,
  set: setFxEnabled,
  close: closeEffect,
  setClose: setCloseEffect,
  list: fxList,
});
