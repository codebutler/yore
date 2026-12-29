import { systemPreference } from "./system-preferences.ts";
import { readLocalStorage, writeLocalStorage } from "./storage.ts";
import { DEFAULT_CODE_FONT, parseMonoFontId, type MonoFontId } from "./mono-font-options.ts";

export { MONO_FONT_OPTIONS, type MonoFontId } from "./mono-font-options.ts";

export const MONO_FONT_KEY = systemPreference("yore.monospaceFont");
export const CODE_FONT_KEY = systemPreference("yore.codeFont");
export const MONO_FONT_SIZE_KEY = systemPreference("yore.monospaceFontSize");
export const CODE_FONT_SIZE_KEY = systemPreference("yore.codeFontSize");
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;

function savedSize(key: string): number | null {
  const raw = readLocalStorage(key);
  if (raw === null || raw.trim() === "") return null;
  const size = Number(raw);
  return Number.isInteger(size) && size >= FONT_SIZE_MIN && size <= FONT_SIZE_MAX ? size : null;
}

export function monoFontSizePreference(): number | null {
  return savedSize(MONO_FONT_SIZE_KEY);
}

export function codeFontSizePreference(): number | null {
  return savedSize(CODE_FONT_SIZE_KEY);
}

export function setMonoFontSizePreference(size: number): boolean {
  return Number.isInteger(size) && size >= FONT_SIZE_MIN && size <= FONT_SIZE_MAX
    ? writeLocalStorage(MONO_FONT_SIZE_KEY, String(size))
    : false;
}

export function setCodeFontSizePreference(size: number): boolean {
  return Number.isInteger(size) && size >= FONT_SIZE_MIN && size <= FONT_SIZE_MAX
    ? writeLocalStorage(CODE_FONT_SIZE_KEY, String(size))
    : false;
}
/** The saved system monospace face (font-assets.ts holds the one in use). */
export function monoFontId(): MonoFontId {
  return parseMonoFontId(readLocalStorage(MONO_FONT_KEY));
}

/** Save the face. Returns false when storage is unavailable. */
export function setMonoFontId(id: MonoFontId): boolean {
  return writeLocalStorage(MONO_FONT_KEY, id);
}

export function codeFontId(): MonoFontId {
  return parseMonoFontId(readLocalStorage(CODE_FONT_KEY), DEFAULT_CODE_FONT);
}

export function setCodeFontId(id: MonoFontId): boolean {
  return writeLocalStorage(CODE_FONT_KEY, id);
}
