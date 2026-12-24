// Whether a document window holds a change that its file does not. The edited
// mark does not say: a save leaves it. It is noted where the app runs, and an
// app worker tells the desktop, which has to know it once the app is silent.
import type { DocWin } from "../model.ts";
import { documentsWorkerTransport } from "./transport.ts";

const changes = new WeakMap<DocWin, { count: number; areSaved: boolean }>();

function setSaved(win: DocWin, areSaved: boolean): void {
  documentsWorkerTransport()?.changesSaved(win, areSaved);
}

/** Records a change, or a save that begins. The number is for
 *  `noteChangesSaved`. */
export function noteChange(win: DocWin): number {
  const known = changes.get(win);
  const count = (known?.count ?? 0) + 1;
  changes.set(win, { count, areSaved: false });
  if (known?.areSaved !== false) setSaved(win, false);
  return count;
}

/** Records that the file holds the window's changes up to number `count`. */
export function noteChangesSaved(win: DocWin, count: number): void {
  const known = changes.get(win);
  if (known?.count !== count || known.areSaved) return;
  known.areSaved = true;
  setSaved(win, true);
}

/** On the desktop: what the window's app worker says. */
export function takeChangesSaved(win: DocWin, areSaved: boolean): void {
  changes.set(win, { count: 0, areSaved });
}

/** Whether the file is known to hold all that the window does. */
export function areChangesSaved(win: DocWin): boolean {
  return changes.get(win)?.areSaved ?? false;
}
