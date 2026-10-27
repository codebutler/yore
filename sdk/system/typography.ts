import { configureCoreCodeFont, configureCoreMonoFont } from "../platform/font-assets.ts";
import {
  codeFontId,
  monoFontId,
  MONO_FONT_OPTIONS,
  setCodeFontId,
  setMonoFontId,
  type MonoFontId,
} from "../platform/mono-font-prefs.ts";

export { codeFontId, monoFontId, MONO_FONT_OPTIONS, type MonoFontId };

/** Persist and apply the system monospace choice to terminals and general text. */
export async function setSystemMonoFont(id: MonoFontId): Promise<void> {
  if (id === monoFontId()) return;
  if (!setMonoFontId(id)) throw new Error("Monospace preference could not be saved");
  configureCoreMonoFont(id);
}

/** Persist and apply the code face across both renderers. */
export async function setSystemCodeFont(id: MonoFontId): Promise<void> {
  if (id === codeFontId()) return;
  if (!setCodeFontId(id)) throw new Error("Code font preference could not be saved");
  configureCoreCodeFont(id);
}
