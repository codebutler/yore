import { configureCoreMonoFont } from "../platform/font-assets.ts";
import {
  monoFontId,
  MONO_FONT_OPTIONS,
  setMonoFontId,
  type MonoFontId,
} from "../platform/mono-font-prefs.ts";

export { monoFontId, MONO_FONT_OPTIONS, type MonoFontId };

/** Persist and apply a system monospace choice across every renderer. Open
 * terminals, editors and code text change face in place. */
export async function setSystemMonoFont(id: MonoFontId): Promise<void> {
  if (id === monoFontId()) return;
  if (!setMonoFontId(id)) throw new Error("Monospace preference could not be saved");
  configureCoreMonoFont(id);
}
