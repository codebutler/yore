import { promiseFrom } from "../std/promise.ts";
import { typographyWorkerTransport } from "./typography/internal/transport.ts";
import {
  configureCoreCodeFont,
  configureCoreCodeSize,
  configureCoreMonoFont,
  configureCoreMonoSize,
  coreCodeSize,
  terminalFontSize,
} from "../platform/font-assets.ts";
import {
  codeFontId,
  codeFontSizePreference,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  monoFontId,
  monoFontSizePreference,
  MONO_FONT_OPTIONS,
  setCodeFontId,
  setCodeFontSizePreference,
  setMonoFontId,
  setMonoFontSizePreference,
  type MonoFontId,
} from "../platform/mono-font-prefs.ts";

export {
  codeFontId,
  monoFontId,
  MONO_FONT_OPTIONS,
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  terminalFontSize,
  type MonoFontId,
};

export function codeFontSize(): number {
  return coreCodeSize() ?? (codeFontId() === "spleen" ? 16 : 13);
}

/** Persist and apply the system monospace choice to terminals and general text. */
export function setSystemMonoFont(id: MonoFontId): Promise<void> {
  const remote = typographyWorkerTransport();
  if (remote) return remote.setSystemMonoFont(id);
  return promiseFrom(() => {
    if (id === monoFontId()) return;
    if (!setMonoFontId(id)) throw new Error("Monospace preference could not be saved");
    configureCoreMonoFont(id);
  });
}

/** Persist and apply the code face across both renderers. */
export function setSystemCodeFont(id: MonoFontId): Promise<void> {
  const remote = typographyWorkerTransport();
  if (remote) return remote.setSystemCodeFont(id);
  return promiseFrom(() => {
    if (id === codeFontId()) return;
    if (!setCodeFontId(id)) throw new Error("Code font preference could not be saved");
    configureCoreCodeFont(id);
  });
}

export function setSystemMonoSize(size: number): Promise<void> {
  const remote = typographyWorkerTransport();
  if (remote) return remote.setSystemMonoSize(size);
  return promiseFrom(() => {
    if (size === monoFontSizePreference()) return;
    if (!setMonoFontSizePreference(size)) throw new Error("Terminal font size could not be saved");
    configureCoreMonoSize(size);
  });
}

export function setSystemCodeSize(size: number): Promise<void> {
  const remote = typographyWorkerTransport();
  if (remote) return remote.setSystemCodeSize(size);
  return promiseFrom(() => {
    if (size === codeFontSizePreference()) return;
    if (!setCodeFontSizePreference(size)) throw new Error("Code font size could not be saved");
    configureCoreCodeSize(size);
  });
}
