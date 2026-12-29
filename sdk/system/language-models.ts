/**
 * Language models that run on this computer, whatever runs them: WebGPU in a
 * browser, a program of its own on Linux.
 *
 * A model that has a `package` is installed with it (`ensurePackage`) before
 * it is opened.
 */

import {
  languageModelHost,
  type LanguageModelInfo,
  type LanguageModelOptions,
  type OpenLanguageModel,
} from "../platform/language-models.ts";

export type {
  LanguageModelEnd,
  LanguageModelInfo,
  LanguageModelMessage,
  LanguageModelOptions,
  LanguageModelRequest,
  OpenLanguageModel,
} from "../platform/language-models.ts";

/** Why no model runs on this computer, or null when one can. */
export function languageModelsUnavailable(): string | null {
  const host = languageModelHost();
  return host ? host.unavailable() : "nothing on this computer runs language models";
}

/** The models there are now, and the one for a user who chose none. */
export async function listLanguageModels(): Promise<{
  readonly models: readonly LanguageModelInfo[];
  readonly preferred: string;
}> {
  return (await languageModelHost()?.list()) ?? { models: [], preferred: "" };
}

/** Why a model that is no longer listed cannot be used now ("Ollama is not
 *  running"), or null for one that never was. */
export const missingLanguageModel = (id: string): string | null =>
  languageModelHost()?.missing(id) ?? null;

/** Opens a model, which closes the one that was open. */
export function openLanguageModel(
  id: string,
  options?: LanguageModelOptions,
): Promise<OpenLanguageModel> {
  const host = languageModelHost();
  return host
    ? host.open(id, options)
    : Promise.reject(new Error("Nothing on this computer runs language models"));
}
