// Desktop-effect toggles.
//
// The Compiz-era extras (wobbly drag/resize, a close-window dissolve, genie
// minimize) only run where the html-in-canvas hosts are live — they need a
// window texture, which only the permanent hosts can give us. Genie is on by
// default there; wobbly is opt-in (it decorates every drag, which is a lot of
// jelly for a default). The Appearance panel (`settings-display`) is the
// control panel; the console knob still works too:
//
//     yoreFx.set("wobbly", true)    // persists across reloads
//     yoreFx.get("genie")           // → true
//     yoreFx.setClose("dust")       // "fade" | "burn" | "dust" | "wipe"
//     yoreFx.list()                 // → { wobbly, genie, cyber, cyberSounds, close }
//     yoreFx.cyber()                // → Cyber FX master (yore.fx.cyber)
//
// Cyber FX (`yore.fx.cyber`, default off) is the 2advanced-style ambient
// layer — scanlines, boot readout, transitions, UI sounds. Unlike the
// Compiz extras most of it works in plain DOM. `yore.fx.cyberSounds`
// (default on) gates its sound scheme and only counts while the master is on.
//
// The desktop cube (virtual-desktop switch) has no toggle — it always plays
// when the browser supports the permanent hosts (`hostsEnabled()`), same as
// every other html-in-canvas extra's hard requirement; there's no reason to
// let someone turn off a free 3D flourish that costs nothing when unsupported.
//
// The close effect is a CHOICE, not a toggle — fade, burn, dust and wipe are
// mutually exclusive looks for the same moment — so it has its own key. With
// no stored choice, Cyber FX makes the default wipe. Kept DOM-light
// so it imports clean under `bun test`.

import { setDevHook } from "../../../platform/dev-hooks.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import type { WindowCloseEffect } from "../../../platform/renderer/window-effects-contract.ts";
import { emit } from "../../bus.ts";

/** Emitted with `{ name, on }` after an effect is switched (Cyber FX follows it). */
export const TOPIC_FX_CHANGED = "yore.appearance.fx";

export type FxName = "wobbly" | "genie" | "cyber" | "cyberSounds";
export type CloseEffect = WindowCloseEffect;

const KEY_PREFIX = "yore.fx.";
const NAMES: FxName[] = ["wobbly", "genie", "cyber", "cyberSounds"];
const DEFAULTS: Record<FxName, boolean> = {
  wobbly: false,
  genie: true,
  cyber: false,
  cyberSounds: true,
};

const CLOSE_KEY = "yore.fx.close";
/** Pre-choice boolean; `"0"` meant the user turned the fire off. */
const LEGACY_BURN_KEY = "yore.fx.burn";
export const CLOSE_EFFECTS: readonly CloseEffect[] = ["fade", "burn", "dust", "wipe"];
const DEFAULT_CLOSE: CloseEffect = "fade";

/**
 * Stored `"1"`/`"0"` wins; anything else is the effect's default. Read from
 * storage each time (like `closeEffect`) so the panel, the console and
 * another tab always agree — the reads happen at gesture starts, not per
 * frame.
 */
export function fxEnabled(name: FxName): boolean {
  const raw = readLocalStorage(KEY_PREFIX + name);
  if (raw === "1") return true;
  if (raw === "0") return false;
  return DEFAULTS[name];
}

/** Turns the effect `name` on or off (remembered); it answers the setting it stored. */
export function setFxEnabled(name: FxName, on: boolean): boolean {
  const v = !!on;
  writeLocalStorage(KEY_PREFIX + name, v ? "1" : "0");
  emit(TOPIC_FX_CHANGED, { name, on: v });
  return v;
}

/** The Cyber FX master switch (scanlines, boot readout, transitions). */
export function cyberFx(): boolean {
  return fxEnabled("cyber");
}

/** UI sounds play only while the master is on. */
export function cyberSounds(): boolean {
  return cyberFx() && fxEnabled("cyberSounds");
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
 * fade is the default now (wipe while Cyber FX is on).
 */
export function closeEffect(): CloseEffect {
  const raw = readLocalStorage(CLOSE_KEY);
  if (isCloseEffect(raw)) return raw;
  if (readLocalStorage(LEGACY_BURN_KEY) === "1") return "burn";
  return cyberFx() ? "wipe" : DEFAULT_CLOSE;
}

/** Chooses the effect a window plays as it closes (remembered); an unknown one is `fade`. */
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
  cyber: cyberFx,
});
