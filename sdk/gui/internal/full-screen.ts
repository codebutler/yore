// The films this program shows over the whole screen (a player's Full Screen).
// They are layers of its own, not windows, so nothing else hears of them.
import { signal, untrack, type ReadSignal } from "../../std/signal.ts";

const shown = signal(0);

export const fullScreenShown: ReadSignal<number> = shown;

/** Counts one, until the answer is run. */
export function showsFullScreen(): () => void {
  const add = (more: number) => {
    shown.set(untrack(() => shown.get()) + more);
  };
  let on = true;
  add(1);
  return () => {
    if (!on) return;
    on = false;
    add(-1);
  };
}
