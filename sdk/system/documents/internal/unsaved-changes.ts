// Whether a document window holds a change that its file does not. The edited
// mark does not say: a save leaves it. It is noted where the app runs, and an
// app worker tells the desktop, which has to know it once the app is silent.
import type { DocWin } from "../model.ts";
import { documentsWorkerTransport } from "./transport.ts";

interface Changes {
  readonly count: number;
  /** The file holds all of them. */
  readonly areSaved: boolean;
  /** Text is being typed that is in no save until its box is left. */
  readonly isTyping: boolean;
}
const changes = new WeakMap<DocWin, Changes>();

const holdsNone = ({ areSaved, isTyping }: Changes) => areSaved && !isTyping;

function note(win: DocWin, now: Changes): void {
  const known = changes.get(win);
  changes.set(win, now);
  if (!known || holdsNone(known) !== holdsNone(now))
    documentsWorkerTransport()?.changesSaved(win, holdsNone(now));
}

/** Records a change, or a save that begins. The number is for
 *  `noteChangesSaved`. */
export function noteChange(win: DocWin): number {
  const known = changes.get(win);
  const count = (known?.count ?? 0) + 1;
  note(win, { count, areSaved: false, isTyping: known?.isTyping ?? false });
  return count;
}

/** Records that the file holds the window's changes up to number `count`. */
export function noteChangesSaved(win: DocWin, count: number): void {
  const known = changes.get(win);
  if (known?.count === count) note(win, { ...known, areSaved: true });
}

/** Records whether text is being typed that no save has. */
export function noteTyping(win: DocWin, isTyping: boolean): void {
  const known = changes.get(win);
  if ((known?.isTyping ?? false) === isTyping) return;
  note(win, { ...(known ?? { count: 0, areSaved: true }), isTyping });
}

/** On the desktop: what the window's app worker says. */
export function takeChangesSaved(win: DocWin, areSaved: boolean): void {
  changes.set(win, { count: 0, areSaved, isTyping: false });
}

/** Whether the file is known to hold all that the window does; null when
 *  nothing was changed. */
export function areChangesSaved(win: DocWin): boolean | null {
  const known = changes.get(win);
  return known ? holdsNone(known) : null;
}
