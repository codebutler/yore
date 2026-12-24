// What a document window still owes its file: whether its latest save failed,
// and the saves it makes as it closes and as its app quits: the sharing ends
// first, so that what the others drew or typed until then is written too. Each
// realm (the desktop, an app's worker) keeps its own record, so the save of an
// app in a worker is judged where it ran. It shows nothing.
import type { DocWin, DocumentCfg } from "../model.ts";

const failures = new WeakMap<DocWin, { readonly error: unknown }>();

/** Windows whose sharing the last save under way has ended. */
const ended = new WeakSet<DocWin>();

/** Whether the window's sharing ended for a last save that has not succeeded. */
export function hasEndedSharing(win: DocWin): boolean {
  return ended.has(win);
}

/** Records that the window's sharing ended for its last save. */
export function noteSharingEnded(win: DocWin): void {
  ended.add(win);
}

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
  ended.delete(win);
  return failures.delete(win);
}

type Saving = Pick<DocumentCfg, "save" | "stopSharing">;

/** Writes what the window holds to its file. Rejects when that failed, also
 *  when the app only reported it (`documentSaveFailed`) and went on. */
async function write(win: DocWin, cfg: Saving): Promise<void> {
  await cfg.save?.(win);
  const failure = failures.get(win);
  if (failure) throw failure.error;
  ended.delete(win);
}

/** Ends the window's sharing. A session that could not be left does not hold
 *  the window: nothing of the user's is lost with it. */
async function endSharing(win: DocWin, cfg: Saving): Promise<void> {
  try {
    const ending = cfg.stopSharing?.(win);
    if (ending && (await ending) !== false) noteSharingEnded(win);
  } catch (error) {
    console.error("[documents] a window could not leave its session:", error);
  }
}

/** The last save of a closing window: its sharing ends, then what it holds is
 *  written. Rejects when that failed; the window stays then. */
export async function lastSave(win: DocWin, cfg: Saving): Promise<void> {
  if (cfg.stopSharing) await endSharing(win, cfg);
  await write(win, cfg);
}

/**
 * The last saves of an app that quits. What each window holds is captured
 * before this returns, since a forced quit takes the windows away at once;
 * then its sharing ends, and what the others changed until then is written
 * too. A window that closed has made its last save. Rejects once all are done,
 * when one failed.
 */
export async function saveForQuit(windows: readonly DocWin[], cfg: Saving): Promise<void> {
  const results = await Promise.allSettled(
    windows
      .filter((win) => !win.isClosed())
      .map(async (win) => {
        const saved = write(win, cfg);
        if (!cfg.stopSharing) return saved;
        // One that failed is tried once more below.
        await saved.catch(() => {});
        await endSharing(win, cfg);
        return win.isClosed() ? saved : write(win, cfg);
      }),
  );
  const failed = results.flatMap((result): unknown[] =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failed.length === 1) throw failed[0];
  if (failed.length) throw new AggregateError(failed, "Documents could not be saved");
}
