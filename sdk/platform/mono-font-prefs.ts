import { readLocalStorage, writeLocalStorage } from "./storage.ts";
import { parseMonoFontId, type MonoFontId } from "./mono-font-options.ts";

export { MONO_FONT_OPTIONS, type MonoFontId } from "./mono-font-options.ts";

export const MONO_FONT_KEY = "yore.monospaceFont";
/** The system font is fixed for one desktop lifetime. Switching it restarts
 * the desktop so terminal cell geometry and native font providers agree. */
export function monoFontId(): MonoFontId {
  return parseMonoFontId(readLocalStorage(MONO_FONT_KEY));
}

/** Store the next desktop's face. Returns false when storage is unavailable. */
export function setMonoFontId(id: MonoFontId): boolean {
  return writeLocalStorage(MONO_FONT_KEY, id);
}
