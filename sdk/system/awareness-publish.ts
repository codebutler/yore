/**
 * Publish app activity to the desktop's local awareness snapshot.
 *
 * Tasks reports due items here so the tray and Butler see the same count.
 *
 * @example
 * ```wren
 * import "system/awareness-publish" for Awareness
 * Awareness.setTasksDueToday(2)
 * ```
 *
 * @wren-service Awareness
 */

import { setTasksDueToday as publishTasksDueToday } from "./awareness.ts";

/** The number of unfinished tasks due today or earlier. */
export function setTasksDueToday(count: number): void {
  publishTasksDueToday(Math.max(0, Math.floor(count)));
}
