/**
 * Publish app activity to the desktop's local awareness snapshot.
 *
 * Tasks reports due items here, and Mail its unread letters, so the tray
 * and Butler see the same counts.
 *
 * @example
 * ```wren
 * import "system/awareness-publish" for Awareness
 * Awareness.setTasksDueToday(2)
 * ```
 *
 * @wren-service Awareness
 */

import {
  setMailUnread as publishMailUnread,
  setTasksDueToday as publishTasksDueToday,
} from "./awareness.ts";

/** The number of unfinished tasks due today or earlier. */
export function setTasksDueToday(count: number): void {
  publishTasksDueToday(Math.max(0, Math.floor(count)));
}

/**
 * The number of unread letters in the Inbox.
 *
 * @example
 * ```wren
 * import "system/awareness-publish" for Awareness
 * Awareness.setMailUnread(3)
 * ```
 */
export function setMailUnread(count: number): void {
  publishMailUnread(Math.max(0, Math.floor(count)));
}
