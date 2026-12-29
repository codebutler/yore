import { untilAborted } from "../../archive/internal/until.ts";

/** What someone who waits for Linux hears when it was shut down instead. */
export class LinuxStoppedError extends Error {
  constructor() {
    super("Linux was shut down.");
    this.name = "LinuxStoppedError";
  }
}

/** Waits for a step of a start, and no longer once Linux was stopped. The step
 *  itself goes on, so it must be one that may finish unheard. */
export function unlessStopped<T>(stopped: AbortSignal, step: () => Promise<T>): Promise<T> {
  return untilAborted(stopped, step, () => new LinuxStoppedError());
}
