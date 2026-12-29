// Language models that run on this computer: the contract of the engine a
// host has for them, and where it is bound. Each engine brings its own list of
// models: what WebGPU runs in a browser is not what a processor runs, and what
// a program asks of either is the same.

export interface LanguageModelInfo {
  /** What `open` takes; only this host's engine knows more of it. */
  readonly id: string;
  readonly label: string;
  /** How much of it is fetched, or lies on the disk. */
  readonly bytes?: number;
  /** What a user wants to know before choosing it ("needs ~6.3 GB GPU"). */
  readonly note?: string;
  /** The package that has to be installed before it is opened. */
  readonly package?: string;
  /** Why this computer cannot run it. */
  readonly unavailable?: string;
}

export interface LanguageModelMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface LanguageModelRequest {
  readonly messages: readonly LanguageModelMessage[];
  /** A JSON schema the answer follows, enforced as it is written. */
  readonly schema?: object;
  /** Not asked for by the user: it does not count as use of the model. */
  readonly background?: boolean;
}

/** A model that is ready to answer. */
export interface OpenLanguageModel {
  /** Its answer, without what it thought. Rejects when the signal aborts. */
  ask(request: LanguageModelRequest, signal?: AbortSignal): Promise<string>;
  /** Gives back the memory it takes. */
  close(): Promise<void>;
}

/** Why a model is no longer open though nobody closed it: it was not used for
 *  long, or it failed (`message` says how). */
export type LanguageModelEnd =
  | { readonly why: "idle" }
  | { readonly why: "failed"; readonly message: string };

export interface LanguageModelOptions {
  /** How much of a conversation it can look back on, in tokens; the engine's
   *  own when absent. */
  readonly contextTokens?: number;
  /** How far it is with getting ready, from 0 to 1. */
  readonly onProgress?: (done: number) => void;
  /** It went away by itself. Not called after `close`. */
  readonly onEnd?: (end: LanguageModelEnd) => void;
}

export interface LanguageModelHost {
  /** Why no model runs on this computer, or null when one can. */
  unavailable(): string | null;
  /** The models there are now, and the one for a user who chose none. */
  list(): Promise<{ readonly models: readonly LanguageModelInfo[]; readonly preferred: string }>;
  /** Why a model that is not in the list cannot be used now, for one that was
   *  there and may be again; null for one this engine never had. */
  missing(id: string): string | null;
  /** Opens a model, which closes the one that was open. */
  open(id: string, options?: LanguageModelOptions): Promise<OpenLanguageModel>;
}

let current: LanguageModelHost | null = null;

export function bindLanguageModelHost(host: LanguageModelHost): () => void {
  if (current) throw new Error("The language model host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** The bound engine, or null where there is none. */
export const languageModelHost = (): LanguageModelHost | null => current;
