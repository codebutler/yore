// What a document window still owes its file: whether its latest save failed,
// and the save it makes as it closes. Each realm (the desktop, an app's
// worker) keeps its own record, so the save of an app in a worker is judged
// where it ran. It shows nothing.
import type { DocWin, DocumentCfg } from "../model.ts";

const failures = new WeakMap<DocWin, { readonly error: unknown }>();

/** Whether the window holds edits a failed save left unsaved. */
export function hasFailedSave(win: DocWin): boolean {
  return failures.has(win);
}

/** Records a failed save; false when the one before it had failed too. */
export function noteFailedSave(win: DocWin, error: unknown): boolean {
  if (failures.has(win)) return false;
  failures.set(win, { error });
  return true;
}

/** Records a save that succeeded; false when none had failed. */
export function noteSave(win: DocWin): boolean {
  return failures.delete(win);
}

/** Writes what the window holds to its file. Rejects when that failed, also
 *  when the app only reported it (`documentSaveFailed`) and went on. */
export async function lastSave(win: DocWin, cfg: Pick<DocumentCfg, "save">): Promise<void> {
  await cfg.save?.(win);
  const failure = failures.get(win);
  if (failure) throw failure.error;
}
