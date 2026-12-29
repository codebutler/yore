// What a visitor or a program sends, less what would answer a question that
// gives a permission. It reaches everything else. A person at another computer
// may have such a question taken away unanswered, by Escape, or nobody could use
// the desktop from afar once a program asked one; a program may not.
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import type { SentEvent } from "./remote-input.ts";

const [MOTION, PRESS, RELEASE, WHEEL, KEY_DOWN, KEY_UP, TEXT, PREEDIT] = [2, 3, 4, 5, 6, 7, 8, 9];
const FINGER = 39;
const ESCAPE = 1;
const [DOWN, UP, CANCEL] = [1, 3, 4];

export interface SentInputOptions {
  /** What a press there goes to; null for nothing, and undefined while that
   *  cannot be told. */
  readonly rootAt: (x: number, y: number) => WidgetId | null | undefined;
  /** What has the keyboard. */
  readonly keyboardRoot: () => WidgetId | null;
  /** Whether that asks for a permission. */
  readonly asks: (root: WidgetId) => boolean;
  /** Takes that away unanswered; false when only a no closes it. */
  readonly takeAway: (root: WidgetId) => boolean;
}

/** Whether an event goes on. What was kept back is let go unheard too; what
 *  was heard before the question came is let go as ever. */
export function createSentInput(
  options: SentInputOptions,
): (event: Pick<SentEvent, "values" | "person"> | null) => boolean {
  const { rootAt, keyboardRoot, asks, takeAway } = options;
  /** The buttons, keys and fingers nobody heard go down. */
  const buttons = new Set<number>();
  const keys = new Set<number>();
  const fingers = new Set<number>();
  const keptAt = (x: number, y: number) => {
    const root = rootAt(x, y);
    return root === undefined || (root !== null && asks(root));
  };
  /** The question that has the keyboard. */
  const asking = () => {
    const root = keyboardRoot();
    return root !== null && asks(root) ? root : null;
  };
  return (event) => {
    if (!event) {
      buttons.clear();
      return true;
    }
    const { values } = event;
    const [kind, , x = 0, y = 0, which = 0, finger = 0] = values;
    switch (kind) {
      // The pointer does not go there either: the next press here, by whoever
      // sits here, would be on the question.
      case MOTION:
      case WHEEL:
        return !keptAt(x, y);
      case PRESS:
        if (!keptAt(x, y)) return true;
        buttons.add(which);
        return false;
      case RELEASE:
        return !buttons.delete(which);
      case KEY_DOWN: {
        const key = values[13] ?? 0;
        const again = values[9] !== 0;
        // By itself, and pressed now: one held on was meant for something else.
        const takesAway = event.person === true && key === ESCAPE && !values[8] && !again;
        const root = asking();
        if (root !== null && (!takesAway || takeAway(root))) {
          if (!again) keys.add(key);
          return false;
        }
        // One that is held on is heard from here.
        keys.delete(key);
        return true;
      }
      case KEY_UP:
        return !keys.delete(values[13] ?? 0);
      case TEXT:
      case PREEDIT:
        return asking() === null;
      case FINGER:
        if (which === DOWN && keptAt(x, y)) fingers.add(finger);
        else if (which === UP || which === CANCEL) return !fingers.delete(finger);
        return !fingers.has(finger);
      default:
        return true;
    }
  };
}
