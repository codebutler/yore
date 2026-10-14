import { endSession } from "../platform/session.ts";
import {
  monoFontId,
  MONO_FONT_OPTIONS,
  setMonoFontId,
  type MonoFontId,
} from "../platform/mono-font-prefs.ts";

export { monoFontId, MONO_FONT_OPTIONS, type MonoFontId };

/** Persist and apply a system monospace choice across every renderer. */
export async function setSystemMonoFont(id: MonoFontId): Promise<void> {
  if (id === monoFontId()) return;
  if (!setMonoFontId(id)) throw new Error("Monospace preference could not be saved");
  await endSession("restart");
}
