import { systemPreference } from "../../../platform/system-preferences.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

export type ColorSchemeChoice = "automatic" | "light" | "dark";
export const COLOR_SCHEME_KEY = systemPreference("yore.colorScheme");

export function parseColorSchemeChoice(value: string | null): ColorSchemeChoice {
  return value === "light" || value === "dark" ? value : "automatic";
}

/** Automatic follows the host's light/dark preference. */
export function colorSchemeChoice(): ColorSchemeChoice {
  return parseColorSchemeChoice(readLocalStorage(COLOR_SCHEME_KEY));
}

/** Keep the requested mode for this user; automatic follows the host. */
export function setColorSchemeChoice(choice: ColorSchemeChoice): void {
  writeLocalStorage(COLOR_SCHEME_KEY, choice);
}
