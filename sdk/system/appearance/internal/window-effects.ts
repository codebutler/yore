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
//     yoreFx.setOpen("interlace")   // "fade" | "interlace"
//
// UI sounds work in plain DOM. The old Cyber FX preference supplies the
// initial sound setting until it is changed.
//
// The desktop cube (virtual-desktop switch) has no toggle — it always plays
// when the browser supports the permanent hosts (`hostsEnabled()`), same as
// every other html-in-canvas extra's hard requirement; there's no reason to
// let someone turn off a free 3D flourish that costs nothing when unsupported.
//
// The close effect is a CHOICE, not a toggle — fade, burn, dust and wipe are
// mutually exclusive looks for the same moment — so it has its own key. With
// no stored choice, the old Cyber FX preference makes the default wipe. Kept DOM-light
// so it imports clean under `bun test`.

import { systemPreference } from "../../../platform/system-preferences.ts";
import { setDevHook } from "../../../platform/dev-hooks.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import type { WindowCloseEffect } from "../../../platform/renderer/window-effects-contract.ts";
import { emit } from "../../bus.ts";

/** Emitted with `{ name, on }` after an effect is switched. */
export const TOPIC_FX_CHANGED = "yore.appearance.fx";

export type FxName = "wobbly" | "genie" | "uiSounds";
export type CloseEffect = WindowCloseEffect;
export type OpenEffect = "fade" | "interlace";

const NAMES: FxName[] = ["wobbly", "genie", "uiSounds"];
const DEFAULTS: Record<FxName, boolean> = {
  wobbly: false,
  genie: true,
  uiSounds: false,
};

const KEYS: Record<FxName, string> = {
  wobbly: systemPreference("yore.fx.wobbly"),
  genie: systemPreference("yore.fx.genie"),
  uiSounds: systemPreference("yore.fx.uiSounds"),
};
const CLOSE_KEY = systemPreference("yore.fx.close");
const OPEN_KEY = systemPreference("yore.fx.open");
const LEGACY_CYBER_KEY = systemPreference("yore.fx.cyber");
const LEGACY_SOUNDS_KEY = systemPreference("yore.fx.cyberSounds");
/** Pre-choice boolean; `"0"` meant the user turned the fire off. */
const LEGACY_BURN_KEY = systemPreference("yore.fx.burn");
export const CLOSE_EFFECTS: readonly CloseEffect[] = ["fade", "burn", "dust", "wipe"];
const DEFAULT_CLOSE: CloseEffect = "fade";

/**
 * Stored `"1"`/`"0"` wins; otherwise an old Cyber FX sound choice or the effect's
 * default applies. Read from storage each time (like `closeEffect`) so the panel and the console
 * always agree — the reads happen at gesture starts, not per
 * frame.
 */
export function fxEnabled(name: FxName): boolean {
  const raw = readLocalStorage(KEYS[name]);
  if (raw === "1") return true;
  if (raw === "0") return false;
  if (name === "uiSounds") {
    const oldSounds = readLocalStorage(LEGACY_SOUNDS_KEY);
    if (oldSounds === "0") return false;
  }
  if (name === "uiSounds") {
    const oldCyber = readLocalStorage(LEGACY_CYBER_KEY);
    if (oldCyber === "1") return true;
  }
  return DEFAULTS[name];
}

/** Turns the effect `name` on or off (remembered); it answers the setting it stored. */
export function setFxEnabled(name: FxName, on: boolean): boolean {
  // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- scripting callers preserve JavaScript truthiness coercion at runtime.
  const v = !!on;
  writeLocalStorage(KEYS[name], v ? "1" : "0");
  emit(TOPIC_FX_CHANGED, { name, on: v });
  return v;
}

export const OPEN_EFFECTS: readonly OpenEffect[] = ["fade", "interlace"];

/** Which effect plays as a window opens: a plain fade or interlaced bands. */
export function openEffect(): OpenEffect {
  const raw = readLocalStorage(OPEN_KEY);
  if (raw === "fade" || raw === "interlace") return raw;
  return readLocalStorage(LEGACY_CYBER_KEY) === "1" ? "interlace" : "fade";
}

/** Chooses the window opening effect (remembered); an unknown one becomes fade. */
export function setOpenEffect(style: OpenEffect): OpenEffect {
  const value = OPEN_EFFECTS.includes(style) ? style : "fade";
  writeLocalStorage(OPEN_KEY, value);
  return value;
}

function isCloseEffect(v: unknown): v is CloseEffect {
  return CLOSE_EFFECTS.includes(v as CloseEffect);
}

/**
 * Which dissolve plays when a window closes; `fade` is the plain close.
 * Reads storage each time (a close is rare and the read is trivial) so the
 * panel and the console always agree. Migrates the old
 * `yore.fx.burn` boolean: a user who had it explicitly on keeps the fire, one
 * who had switched it off gets the plain fade. The old Cyber FX setting
 * supplies wipe as the initial choice until a close effect is selected.
 */
export function closeEffect(): CloseEffect {
  const raw = readLocalStorage(CLOSE_KEY);
  if (isCloseEffect(raw)) return raw;
  if (readLocalStorage(LEGACY_BURN_KEY) === "1") return "burn";
  return readLocalStorage(LEGACY_CYBER_KEY) === "1" ? "wipe" : DEFAULT_CLOSE;
}

/** Chooses the effect a window plays as it closes (remembered); an unknown one is `fade`. */
export function setCloseEffect(style: CloseEffect): CloseEffect {
  const v = isCloseEffect(style) ? style : DEFAULT_CLOSE;
  writeLocalStorage(CLOSE_KEY, v);
  return v;
}

export function fxList(): Record<FxName, boolean> & { open: OpenEffect; close: CloseEffect } {
  const out = {} as Record<FxName, boolean> & { open: OpenEffect; close: CloseEffect };
  for (const n of NAMES) out[n] = fxEnabled(n);
  out.open = openEffect();
  out.close = closeEffect();
  return out;
}

setDevHook("yoreFx", {
  get: fxEnabled,
  set: setFxEnabled,
  open: openEffect,
  setOpen: setOpenEffect,
  close: closeEffect,
  setClose: setCloseEffect,
  list: fxList,
});
