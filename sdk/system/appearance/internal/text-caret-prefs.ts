import { systemPreference } from "../../../platform/system-preferences.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { parseTextCaretStyle, type TextCaretStyle } from "../../../platform/renderer/text-caret.ts";

export type { TextCaretStyle };
export const TEXT_CARET_STYLE_KEY = systemPreference("yore.textCaretStyle");

/** The insertion caret in text fields and editors. Defaults to a block. */
export function textCaretStyle(): TextCaretStyle {
  return parseTextCaretStyle(readLocalStorage(TEXT_CARET_STYLE_KEY));
}

/** Change the insertion caret everywhere and remember the choice. */
export function setTextCaretStyle(style: TextCaretStyle): void {
  writeLocalStorage(TEXT_CARET_STYLE_KEY, parseTextCaretStyle(style));
}
