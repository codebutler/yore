// The words inside the user's files, kept so that Find is quick: off until the
// user says yes, and a host's own to read, keep and delete. Bound where the
// computer has it (Linux: yore-search); elsewhere null, and Find knows names
// alone.

/** A file that holds what was asked for. */
export interface TextHit {
  readonly path: string;
  /** Some words around the first of them; "" when it was not read again. */
  readonly around: string;
}

export interface TextIndexState {
  readonly isOn: boolean;
  /** The files whose words it has; null while that is not known. */
  readonly files: number | null;
  /** Those it has yet to read. */
  readonly left: number;
  /** What it takes on the disk. */
  readonly bytes: number;
  /** Why it does not read on now; "stuck": it cannot read files at all. */
  readonly waits: "" | "battery" | "busy" | "stuck";
}

export interface TextIndexHost {
  /** The folder whose files are read. */
  readonly folder: string;
  read(): TextIndexState;
  /** Hears each change; it is asked for more than on and off from the first
   *  who listens. */
  subscribe(listener: () => void): () => void;
  /** The files under `folder` with words that begin with each of `words`, the
   *  newest first. Files that changed meanwhile are read, too: ask again when
   *  the state changed. */
  find(words: string, folder: string, most: number): Promise<readonly TextHit[]>;
  /** Off deletes everything that is kept. */
  switchOn(on: boolean): Promise<void>;
}

let host: TextIndexHost | null = null;

export function bindTextIndexHost(made: TextIndexHost): () => void {
  if (host) throw new Error("The text index is already bound");
  host = made;
  return () => {
    if (host === made) host = null;
  };
}

export const textIndexHost = (): TextIndexHost | null => host;
