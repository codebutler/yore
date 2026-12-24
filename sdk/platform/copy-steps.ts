// What a copy says while it runs, and where it may be stopped.

import { YoreError } from "../std/errors.ts";

/** What there is of a copy: a part, which is taken back when it is stopped, or
 *  all of it, and then it is not stopped any more. */
export type CopyMade = "nothing" | "part" | "all";

/** Who asked for a copy: hears how far it is, and may stop it. */
export interface CopyWatch {
  /** Stops the copy, which then rejects with the signal's reason. */
  readonly signal?: AbortSignal | undefined;
  /** Hears the name of the file it is at, and how many bytes are copied. */
  readonly onProgress?:
    | ((progress: { readonly name: string; readonly done: number }) => void)
    | undefined;
  /** Hears what there is of it, each time that changes. */
  readonly onMade?: ((made: CopyMade) => void) | undefined;
  /** How long it may take to end once it is stopped (`STOPPING_MS` when none). */
  readonly stoppingMs?: number | undefined;
}

/** The steps of one copy, told to whoever watches it. */
export interface CopySteps {
  /** Whether somebody watches: a long file is copied in pieces then. */
  readonly isWatched: boolean;
  /** Rejects once the copy is to stop. */
  goOn(): void;
  /** Says what there is of the copy (nothing at first). */
  made(what: CopyMade): void;
  /** The file or folder that is next. */
  at(name: string): void;
  /** So many bytes more are copied. */
  copied(bytes: number): void;
}

export function copySteps({ signal, onProgress, onMade }: CopyWatch = {}): CopySteps {
  let [name, done] = ["", 0];
  const goOn = () => {
    signal?.throwIfAborted();
  };
  return {
    isWatched: Boolean(signal ?? onProgress),
    goOn,
    made(what) {
      onMade?.(what);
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

/** (A slow server takes a while for the piece it is at.) */
const STOPPING_MS = 5000;

/** Lets go of a copy that is stopped and does not end: a server that does not
 *  answer keeps nobody waiting. The copy itself goes on until it hears that it is
 *  stopped, and takes back what it made. `to`: where its user sees it. */
export function lettingGo(
  { signal, stoppingMs = STOPPING_MS }: CopyWatch,
  from: string,
  to: string,
) {
  let made = "nothing" as CopyMade;
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1) || "/";
  const unfinished = () =>
    new YoreError(
      `An unfinished copy of “${nameOf(from)}” is still in “${nameOf(to.slice(0, to.lastIndexOf("/")))}”.`,
      "ECANCELED",
    );
  return {
    /** For the copy's `CopyWatch`. */
    onMade: (what: CopyMade): void => {
      made = what;
    },
    run: async <T>(work: () => Promise<T>): Promise<T> => {
      if (!signal) return work();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stop = () => {};
      const late = new Promise<never>((_, reject) => {
        stop = () => {
          timer = setTimeout(() => {
            if (made !== "all") reject(made === "part" ? unfinished() : (signal.reason as Error));
          }, stoppingMs);
        };
      });
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
      try {
        return await Promise.race([work(), late]);
      } catch (error) {
        // (It could not take back what it had made.)
        throw signal.aborted && made === "part" ? unfinished() : error;
      } finally {
        signal.removeEventListener("abort", stop);
        clearTimeout(timer);
      }
    },
  };
}
