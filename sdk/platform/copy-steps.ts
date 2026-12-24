// What a copy says while it runs, and where it may be stopped.

/** Who asked for a copy: hears how far it is, and may stop it. */
export interface CopyWatch {
  /** Stops the copy, which then rejects with the signal's reason. */
  readonly signal?: AbortSignal | undefined;
  /** Hears the name of the file it is at, and how many bytes are copied. */
  readonly onProgress?:
    | ((progress: { readonly name: string; readonly done: number }) => void)
    | undefined;
}

/** The steps of one copy, told to whoever watches it. */
export interface CopySteps {
  /** Whether somebody watches: a long file is copied in pieces then. */
  readonly isWatched: boolean;
  /** Rejects once the copy is to stop. */
  goOn(): void;
  /** Rejects as `goOn` does. From here on the copy is not stopped any more. */
  commit(): void;
  /** Whether it was stopped, and not too late. */
  readonly isStopped: boolean;
  /** The file or folder that is next. */
  at(name: string): void;
  /** So many bytes more are copied. */
  copied(bytes: number): void;
}

export function copySteps({ signal, onProgress }: CopyWatch = {}): CopySteps {
  let [name, done, isCommitted] = ["", 0, false];
  const goOn = () => {
    signal?.throwIfAborted();
  };
  return {
    isWatched: Boolean(signal ?? onProgress),
    goOn,
    commit() {
      goOn();
      isCommitted = true;
    },
    get isStopped() {
      return !isCommitted && signal?.aborted === true;
    },
    at(next) {
      goOn();
      name = next;
      onProgress?.({ name, done });
    },
    copied(bytes) {
      done += bytes;
      onProgress?.({ name, done });
    },
  };
}
