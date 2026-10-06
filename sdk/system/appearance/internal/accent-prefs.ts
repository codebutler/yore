// System accent color.
//
// The Appearance panel (`settings-display`) is the control panel; the console
// knob still works too:
//
//     yoreAccent.get()            // → "blue"
//     yoreAccent.set("purple")    // persists across reloads, applies live
//     yoreAccent.list()           // → [{ id, label }, …]
//
// The live look is `data-accent` on <html>, which sdk/platform/renderer/dom/styles/tokens.css keys its
// palettes on (light + dark). Default "blue" is the original token values —
// setting it (or leaving the key unset) is a no-op against :root. The
// attribute name and localStorage key MUST stay in sync with the early
// apply in boot.js (a classic script; it can't import this module).
// Importing this module applies the stored choice, installs the cross-tab
// storage listener, and publishes `window.yoreAccent` — main.ts imports it
// for those side effects (boot.js already stamped the attribute for first
// paint).
//
// Kept DOM-light so it imports clean under `bun test`.

import { setDevHook } from "../../../platform/dev-hooks.ts";
import {
  onLocalStorageKeyChange,
  readLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { applyShellAccent } from "../../../platform/renderer/dom/theme.ts";

import type { AccentId } from "../../../platform/theme-palette.ts";
export type { AccentId } from "../../../platform/theme-palette.ts";

export const DEFAULT_ACCENT: AccentId = "blue";

/** localStorage key — MUST match the string boot.js reads. */
export const ACCENT_KEY = "yore.accent";

export interface AccentSwatch {
  readonly id: AccentId;
  readonly label: string;
  /** Vivid, theme-independent channels for the picker circle. */
  readonly rgb: readonly [number, number, number];
}

// Swatch fills are the picker UI, not the live tokens — theme-palette.ts owns
// --c-accent / --c-fg / --c-bg and the --bg-* surfaces per id. Keep this id
// list in sync with that file.
export const ACCENT_SWATCHES: readonly AccentSwatch[] = [
  { id: "blue", label: "Blue", rgb: [50, 105, 195] },
  { id: "purple", label: "Purple", rgb: [140, 75, 195] },
  { id: "pink", label: "Pink", rgb: [220, 75, 140] },
  { id: "red", label: "Red", rgb: [200, 55, 55] },
  { id: "orange", label: "Orange", rgb: [220, 125, 40] },
  { id: "yellow", label: "Yellow", rgb: [220, 185, 40] },
  { id: "green", label: "Green", rgb: [45, 155, 80] },
  { id: "gray", label: "Gray", rgb: [125, 130, 140] },
];

const IDS = new Set<string>(ACCENT_SWATCHES.map((s) => s.id));

let cached: AccentId | undefined;

export function parseAccentId(value: string | null | undefined): AccentId {
  if (value && IDS.has(value)) return value as AccentId;
  return DEFAULT_ACCENT;
}

function load(): AccentId {
  if (cached !== undefined) return cached;
  const id = parseAccentId(readLocalStorage(ACCENT_KEY));
  cached = id;
  return id;
}

function apply(id: AccentId): void {
  applyShellAccent(id);
}

/** The desktop's accent colour, by id ("blue", "green"…). */
export function accentId(): AccentId {
  return load();
}

/** Changes the accent colour everywhere at once (remembered); an unknown id is blue. */
export function setAccent(id: AccentId | string): AccentId {
  const next = parseAccentId(id);
  cached = next;
  writeLocalStorage(ACCENT_KEY, next);
  apply(next);
  return next;
}

/** Re-apply the stored choice to <html>. Safe to call more than once.
 *  Retired ids (e.g. the old "multicolor" swatch) parse as blue and get
 *  rewritten so boot.js doesn't stamp a dead attribute next load. */
export function applyStoredAccent(): AccentId {
  const id = load();
  apply(id);
  const raw = readLocalStorage(ACCENT_KEY);
  if (raw !== null && raw !== id) writeLocalStorage(ACCENT_KEY, id);
  return id;
}

export function accentList(): ReadonlyArray<{ id: AccentId; label: string }> {
  return ACCENT_SWATCHES.map(({ id, label }) => ({ id, label }));
}

applyStoredAccent();
onLocalStorageKeyChange(ACCENT_KEY, () => {
  cached = undefined;
  applyStoredAccent();
});
setDevHook("yoreAccent", { get: accentId, set: setAccent, list: accentList });
