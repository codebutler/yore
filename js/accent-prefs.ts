// System accent color.
//
// The Appearance panel (`settings-display`) is the control panel; the console
// knob still works too:
//
//     yoreAccent.get()            // → "blue"
//     yoreAccent.set("purple")    // persists across reloads, applies live
//     yoreAccent.list()           // → [{ id, label }, …]
//
// The live look is `data-accent` on <html>, which css/tokens.css keys its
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

export type AccentId = "blue" | "purple" | "pink" | "red" | "orange" | "yellow" | "green" | "gray";

export const DEFAULT_ACCENT: AccentId = "blue";

/** localStorage key — MUST match the string boot.js reads. */
export const ACCENT_KEY = "yore.accent";

export interface AccentSwatch {
  readonly id: AccentId;
  readonly label: string;
  /** CSS background for the picker circle (vivid, theme-independent). */
  readonly swatch: string;
}

// Swatch fills are the picker UI, not the live tokens — tokens.css owns
// --c-accent / --c-fg per id. Keep this id list in sync with that file.
export const ACCENT_SWATCHES: readonly AccentSwatch[] = [
  { id: "blue", label: "Blue", swatch: "rgb(50 105 195)" },
  { id: "purple", label: "Purple", swatch: "rgb(140 75 195)" },
  { id: "pink", label: "Pink", swatch: "rgb(220 75 140)" },
  { id: "red", label: "Red", swatch: "rgb(200 55 55)" },
  { id: "orange", label: "Orange", swatch: "rgb(220 125 40)" },
  { id: "yellow", label: "Yellow", swatch: "rgb(220 185 40)" },
  { id: "green", label: "Green", swatch: "rgb(45 155 80)" },
  { id: "gray", label: "Gray", swatch: "rgb(125 130 140)" },
];

const IDS = new Set<string>(ACCENT_SWATCHES.map((s) => s.id));

let cached: AccentId | undefined;

export function parseAccentId(value: string | null | undefined): AccentId {
  if (value && IDS.has(value)) return value as AccentId;
  return DEFAULT_ACCENT;
}

function load(): AccentId {
  if (cached !== undefined) return cached;
  let id = DEFAULT_ACCENT;
  try {
    id = parseAccentId(localStorage.getItem(ACCENT_KEY));
  } catch {
    // no localStorage (headless tests) — stay at the default
  }
  cached = id;
  return id;
}

function apply(id: AccentId): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-accent", id);
}

export function accentId(): AccentId {
  return load();
}

export function setAccent(id: AccentId | string): AccentId {
  const next = parseAccentId(id);
  cached = next;
  try {
    localStorage.setItem(ACCENT_KEY, next);
  } catch {
    // ignore
  }
  apply(next);
  return next;
}

/** Re-apply the stored choice to <html>. Safe to call more than once.
 *  Retired ids (e.g. the old "multicolor" swatch) parse as blue and get
 *  rewritten so boot.js doesn't stamp a dead attribute next load. */
export function applyStoredAccent(): AccentId {
  const id = load();
  apply(id);
  try {
    const raw = localStorage.getItem(ACCENT_KEY);
    if (raw != null && raw !== id) localStorage.setItem(ACCENT_KEY, id);
  } catch {
    // ignore
  }
  return id;
}

export function accentList(): ReadonlyArray<{ id: AccentId; label: string }> {
  return ACCENT_SWATCHES.map(({ id, label }) => ({ id, label }));
}

if (typeof window !== "undefined") {
  applyStoredAccent();
  window.addEventListener("storage", (e) => {
    if (e.key !== ACCENT_KEY) return;
    cached = undefined;
    applyStoredAccent();
  });
  (window as typeof window & { yoreAccent?: unknown }).yoreAccent = {
    get: accentId,
    set: setAccent,
    list: accentList,
  };
}
