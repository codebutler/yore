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
//     yoreFx.setClose("dust")       // "fade" | "burn" | "dust"
//     yoreFx.list()                 // → { wobbly, genie, cube, close }
//
// The close effect is a CHOICE, not a toggle — burn and dust are mutually
// exclusive looks for the same moment, and `fade` is the plain close (the
// compositor's own alpha fade) — so it has its own key. Kept DOM-light
// so it imports clean under `bun test`.

import { setDevHook } from "../../sdk/platform/dev-hooks.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";
import type { WindowCloseEffect } from "../../sdk/platform/renderer/window-effects-contract.ts";

export type FxName = "wobbly" | "genie" | "cube";
export type CloseEffect = "fade" | WindowCloseEffect;

const KEY_PREFIX = "yore.fx.";
const NAMES: FxName[] = ["wobbly", "genie", "cube"];

const CLOSE_KEY = "yore.fx.close";
/** Pre-choice boolean; `"0"` meant the user turned the fire off. */
const LEGACY_BURN_KEY = "yore.fx.burn";
export const CLOSE_EFFECTS: readonly CloseEffect[] = ["fade", "burn", "dust"];
const DEFAULT_CLOSE: CloseEffect = "fade";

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
 * Which dissolve plays when a window closes; `fade` is the plain close.
 * Reads storage each time (a close is rare and the read is trivial) so the
 * panel, the console and another tab always agree. Migrates the old
 * `yore.fx.burn` boolean: a user who had it explicitly on keeps the fire, one
 * who had switched it off gets the plain fade — as does everyone else, since
 * fade is the default now.
 */
export function closeEffect(): CloseEffect {
  const raw = readLocalStorage(CLOSE_KEY);
  if (isCloseEffect(raw)) return raw;
  return readLocalStorage(LEGACY_BURN_KEY) === "1" ? "burn" : DEFAULT_CLOSE;
}

export function setCloseEffect(style: CloseEffect): CloseEffect {
  const v = isCloseEffect(style) ? style : DEFAULT_CLOSE;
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
