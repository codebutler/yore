import { readLocalStorage, writeLocalStorage } from "./storage.ts";
import { parseMonoFontId, type MonoFontId } from "./mono-font-options.ts";

export { MONO_FONT_OPTIONS, type MonoFontId } from "./mono-font-options.ts";

export const MONO_FONT_KEY = "yore.monospaceFont";
/** The saved system monospace face (font-assets.ts holds the one in use). */
export function monoFontId(): MonoFontId {
  return parseMonoFontId(readLocalStorage(MONO_FONT_KEY));
}

/** Save the face. Returns false when storage is unavailable. */
export function setMonoFontId(id: MonoFontId): boolean {
  return writeLocalStorage(MONO_FONT_KEY, id);
}
