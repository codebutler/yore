import { readLocalStorage, writeLocalStorage } from "./storage.ts";
import { DEFAULT_CODE_FONT, parseMonoFontId, type MonoFontId } from "./mono-font-options.ts";

export { MONO_FONT_OPTIONS, type MonoFontId } from "./mono-font-options.ts";

export const MONO_FONT_KEY = "yore.monospaceFont";
export const CODE_FONT_KEY = "yore.codeFont";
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
