// How long a program that is being closed gets to save its files.

import { LAST_SAVES_MS, SHUTDOWN_GRACE_MS } from "./worker/protocol.ts";

/**
 * What to do with a program that was asked to end at `askedAt` and has not said
 * that it did: `wait` while its files are being served (`serving` requests) or it
 * was heard of lately; `end` one that says nothing; `cut-off` one that is still
 * at it when its time is up. (Times in milliseconds.)
 */
export function lastSaves(now: number, askedAt: number, lastBeat: number, serving: number) {
  if (serving === 0 && now - Math.max(lastBeat, askedAt) >= SHUTDOWN_GRACE_MS) return "end";
  return now - askedAt < LAST_SAVES_MS ? "wait" : "cut-off";
}
