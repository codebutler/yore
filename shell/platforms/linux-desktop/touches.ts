// Which of the window's events are somebody at the computer.
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";

/** How far the pointer goes before it was the user and not the table. */
const NUDGE = 5;
/** The event of a finger: slot 4 is 1 as it comes down, 5 which it is. */
export const FINGER = 39;

export interface Touches {
  /** Whether the event is the user's doing. */
  is(values: NativeSkiaEvent["values"]): boolean;
  /** The pointer's way so far counts no more. */
  forget(): void;
}

export function createTouches(): Touches {
  let travelled = 0;
  return {
    is(values) {
      const kind = values[0] ?? 0;
      if (kind === 3 || kind === 5 || kind === 6) return true;
      if (kind === FINGER) return values[4] === 1;
      if (kind !== 2) return false;
      travelled += Math.abs(values[6] ?? 0) + Math.abs(values[7] ?? 0);
      if (travelled < NUDGE) return false;
      travelled = 0;
      return true;
    },
    forget() {
      travelled = 0;
    },
  };
}
