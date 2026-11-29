// Buzz's settings used to live on the identity record (identity prefs). They
// now live in Prefs under "buzz", where Buzz, the presence broadcaster and the
// chat sounds read them. This moves a user's saved values across once, the
// first time the identity loads, and clears them from the record.

import type { JsonValue } from "../../../std/json-value.ts";

/** The settings that moved. */
export const LEGACY_BUZZ_PREF_KEYS = [
  "soundsEnabled",
  "sendReadReceipts",
  "shareActivity",
  "awayMessage",
] as const;

/** Where the settings go: Prefs' per-app get/set. */
export interface BuzzPrefsTarget {
  get(app: string, key: string): JsonValue | null;
  set(app: string, key: string, value: JsonValue): void;
}

/**
 * Moves Buzz's settings off an identity record's prefs into `target` (app
 * "buzz"). A value Prefs already holds wins over the record's. Returns the
 * record's prefs without those keys, or null when it held none of them (the
 * record needs no rewrite).
 */
export function migrateLegacyBuzzPrefs<T>(
  prefs: Readonly<Record<string, T>> | undefined,
  target: BuzzPrefsTarget,
): Record<string, T> | null {
  if (!prefs) return null;
  const rest: Record<string, T> = { ...prefs };
  let moved = false;
  for (const key of LEGACY_BUZZ_PREF_KEYS) {
    if (!(key in rest)) continue;
    const value = rest[key];
    Reflect.deleteProperty(rest, key);
    moved = true;
    if (typeof value !== "string" && typeof value !== "boolean") continue;
    if (target.get("buzz", key) === null) target.set("buzz", key, value);
  }
  return moved ? rest : null;
}
