// What a document window still owes its file: whether its latest save failed,
// and the saves it makes as it closes and as its app quits: the sharing ends
// first, so that what the others drew or typed until then is written too. Each
// realm (the desktop, an app's worker) keeps its own record, so the save of an
// app in a worker is judged where it ran. It shows nothing.
import { YoreError } from "../../../std/errors.ts";
import { withinTime } from "../../../std/internal/time-limit.ts";
import { isWindowDocumentEdited } from "../../windows/internal/window-policy-state.ts";
import type { DocWin, DocumentCfg } from "../model.ts";
import { codeOf, isUndecidedSave } from "./save-queue.ts";
import { areChangesSaved } from "./unsaved-changes.ts";

const failures = new WeakMap<DocWin, { readonly error: unknown }>();

/** How long a closing window waits, at most: a session that cannot be left or a
 *  disk that does not answer would hold it for ever. */
export const LIMITS = { leave: 12_000, save: 15_000 };

/** Windows whose sharing the last save under way has ended, and whether the
 *  user was told so. */
const ended = new WeakMap<DocWin, { isTold: boolean }>();

/** Whether the window's sharing ended for a last save that has not succeeded. */
export function hasEndedSharing(win: DocWin): boolean {
  return ended.has(win);
}

/** Records that the window's sharing ended for its last save. */
export function noteSharingEnded(win: DocWin): void {
  ended.set(win, { isTold: false });
}

/** Whether the user is still to be told that the window's sharing ended for a
 *  save that then failed. True once: whoever asks tells. */
export function takeSharingEnd(win: DocWin): boolean {
  const end = ended.get(win);
  if (!end || end.isTold) return false;
  end.isTold = true;
  return true;
}

/** Whether the window holds edits a failed save left unsaved. */
export function hasFailedSave(win: DocWin): boolean {
  return failures.has(win);
}

/** Whether they are unsaved only because the user has not said whose version of
 *  the file stays: the window's next save asks again. */
export function awaitsAnswer(win: DocWin): boolean {
  return isUndecidedSave(failures.get(win)?.error);
}

/** Records a failed save; false when the one before it had failed too. (One
 *  that waits for the user's answer has failed at nothing yet.) */
export function noteFailedSave(win: DocWin, error: unknown): boolean {
  const isFirst = !failures.has(win);
  if (!isFirst && !awaitsAnswer(win)) return false;
  failures.set(win, { error });
  return isFirst || !isUndecidedSave(error);
}

/** Records a save that succeeded; false when none had failed. */
export function noteSave(win: DocWin): boolean {
  ended.delete(win);
  return failures.delete(win);
}

type Saving = Pick<DocumentCfg, "save" | "stopSharing" | "isSharing">;

const savings = new WeakMap<DocWin, Saving>();

/** Says how `win` saves and leaves its session, in the realm of its app. */
export function noteSaving(win: DocWin, cfg: Saving): void {
  savings.set(win, cfg);
}

/** Ends the window's sharing, before it shows the file as another program has
 *  it: the others must not go on with the version that went. */
export async function endDocumentSharing(win: DocWin): Promise<void> {
  const cfg = savings.get(win);
  if (cfg?.stopSharing) await endSharing(win, cfg);
}

export function isDocumentShared(win: DocWin): boolean {
  return savings.get(win)?.isSharing?.(win) ?? false;
}

/** The questions a save has put to the user, by the window they are about: how
 *  many are open, and when the last one was answered. */
const questions = new WeakMap<DocWin, { open: number; answeredAt: number }>();

/** Asks the user something that a save of `win` waits for: its time starts anew
 *  with the answer. */
export async function askForSave<T>(win: DocWin, ask: () => Promise<T>): Promise<T> {
  const asked = questions.get(win) ?? { open: 0, answeredAt: -Infinity };
  questions.set(win, asked);
  asked.open++;
  try {
    return await ask();
  } finally {
    asked.open--;
    asked.answeredAt = performance.now();
  }
}

/** Saves that are timed where they are made, in the realm of their app. */
const timedThere = new WeakSet<NonNullable<Saving["save"]>>();

export function noteTimedThere(save: NonNullable<Saving["save"]>): typeof save {
  timedThere.add(save);
  return save;
}

/** Saves that took too long and have not ended since. */
const overdue = new WeakMap<DocWin, Error>();

/** The app's save, for as long as it may take. One that is still under way from
 *  before is not waited for again. */
async function saveInTime(win: DocWin, { save }: Saving, ms: number): Promise<void> {
  if (!save) return;
  const late = overdue.get(win);
  if (late) throw late;
  const saving = Promise.resolve(save(win));
  if (timedThere.has(save)) {
    await saving;
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    const wait = (left: number) => {
      timer = setTimeout(() => {
        const asked = questions.get(win);
        const since = asked?.open ? 0 : performance.now() - (asked?.answeredAt ?? -Infinity);
        if (since < ms) {
          wait(ms - since);
          return;
        }
        const error = new YoreError("The save did not end in time", "ETIMEDOUT");
        overdue.set(win, error);
        const over = () => overdue.delete(win);
        saving.then(over, over);
        reject(error);
      }, left);
    };
    wait(ms);
  });
  try {
    await Promise.race([saving, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

/** Windows whose file is still being looked for, past the time for it. */
const searching = new WeakSet<DocWin>();

/** Windows whose close was decided without knowing where their file is: nobody
 *  was asked whether a draft may go, so it stays. */
const unfound = new WeakSet<DocWin>();

/** `pathInTime`, for the question whether `win` may close. */
export async function pathForClose(
  win: DocWin,
  look: () => Promise<string | null>,
): Promise<string | null> {
  const path = await pathInTime(win, look);
  if (path === null) unfound.add(win);
  else unfound.delete(win);
  return path;
}

export function closesUnfound(win: DocWin): boolean {
  return unfound.has(win);
}

/** Where the file of a closing window is, as `look` finds it. Null when that
 *  takes too long; a look that is still under way is not waited for again. */
export async function pathInTime(
  win: DocWin,
  look: () => Promise<string | null>,
  ms = LIMITS.save,
): Promise<string | null> {
  if (searching.has(win)) return null;
  const looking = look();
  try {
    return await withinTime(() => looking, {
      ms,
      late: () => {
        searching.add(win);
        const over = () => searching.delete(win);
        looking.then(over, over);
        return new YoreError("The file was not found in time", "ETIMEDOUT");
      },
      discard: () => {},
    });
  } catch (error) {
    if (!searching.has(win)) throw error;
    console.warn("[documents] a window closes without knowing where its file is:", error);
    return null;
  }
}

/** Windows of an app that quits whose last save is over or given up; the user
 *  has been told what there was to tell. */
const lastSaved = new WeakSet<DocWin>();

/** False when it was noted before. */
export function noteLastSaved(win: DocWin): boolean {
  if (lastSaved.has(win)) return false;
  lastSaved.add(win);
  return true;
}

/** Whether `win`, which goes with its app before the app has answered, may hold
 *  what its file does not. */
export function mayBeUnsaved(win: DocWin): boolean {
  if (win.isClosed() || lastSaved.has(win)) return false;
  const areSaved = areChangesSaved(win);
  if (areSaved !== null) return !areSaved;
  return isWindowDocumentEdited(win) || hasFailedSave(win);
}

/** Writes what the window holds to its file. Rejects when that failed, also
 *  when the app only reported it (`documentSaveFailed`) and went on. */
async function write(win: DocWin, cfg: Saving, ms = LIMITS.save): Promise<void> {
  const before = failures.get(win);
  await saveInTime(win, cfg, ms);
  const failure = failures.get(win);
  if (!failure) {
    ended.delete(win);
    return;
  }
  // The app cannot save just now (a symbol is being edited), and so asked
  // nothing either.
  if (failure === before && isUndecidedSave(failure.error))
    throw new YoreError("The document was not saved", UNASKED);
  throw failure.error;
}

const UNASKED = "EUNASKED";

/** Whether a last save failed over a question that the user left open before,
 *  and was not asked again. */
export function isUnaskedSave(error: unknown): boolean {
  return codeOf(error) === UNASKED;
}

/** Windows whose session has not been left in time. */
const leaving = new WeakSet<DocWin>();

/** Ends the window's sharing; true when it was shared. A session that cannot be
 *  left, or not in time, does not hold the window: nothing of the user's is lost
 *  with it. */
async function endSharing(win: DocWin, cfg: Saving, ms = LIMITS.leave): Promise<boolean> {
  if (leaving.has(win)) return false;
  const wasShared = cfg.isSharing?.(win) ?? false;
  try {
    const ending = cfg.stopSharing?.(win);
    if (!ending) return false;
    const left = await withinTime(() => ending, {
      ms,
      late: () => {
        leaving.add(win);
        const over = () => leaving.delete(win);
        ending.then(over, over);
        return new YoreError("The session was not left in time", "ETIMEDOUT");
      },
      discard: () => {},
    });
    if (left === false) return false;
  } catch (error) {
    console.error("[documents] a window could not leave its session:", error);
    // Nothing goes to the others any more once it is being left.
    if (!wasShared || !leaving.has(win)) return false;
  }
  noteSharingEnded(win);
  return true;
}

/** The last save of a closing window: its sharing ends, then what it holds is
 *  written. Rejects when that failed, or takes too long; the window stays then.
 *  `onLeft`: its sharing has ended, before it is saved. */
export async function lastSave(
  win: DocWin,
  cfg: Saving,
  { onLeft, limits = LIMITS }: { onLeft?: () => void; limits?: typeof LIMITS } = {},
): Promise<void> {
  if (cfg.stopSharing && (await endSharing(win, cfg, limits.leave))) onLeft?.();
  await write(win, cfg, limits.save);
}

/** How a last save ended. A late one may still get there. */
export type LastSaveOutcome = "saved" | "late" | "failed";

async function saveAndLeave(win: DocWin, cfg: Saving): Promise<void> {
  const first = write(win, cfg);
  if (!cfg.stopSharing) return first;
  // One that failed is tried once more below, unless the user was asked and has
  // not said whose version stays: the quit waits for that.
  const failure = await first.then(
    () => null,
    (error: unknown) => ({ error }),
  );
  if (failure && (isUndecidedSave(failure.error) || isUnaskedSave(failure.error)))
    throw failure.error;
  await endSharing(win, cfg);
  return win.isClosed() ? first : write(win, cfg);
}

/**
 * The last saves of an app that quits. What each window holds is captured
 * before this returns, since a forced quit takes the windows away at once;
 * then its sharing ends, and what the others changed until then is written
 * too. A window that closed has made its last save. Rejects once all are done,
 * when one failed. `over` hears of each window's as soon as it is known: the
 * window may be gone then, so it gets its name too.
 */
export async function saveForQuit(
  windows: readonly DocWin[],
  cfg: Saving,
  over: (win: DocWin, name: string, outcome: LastSaveOutcome) => void = () => {},
): Promise<void> {
  const results = await Promise.allSettled(
    windows
      .filter((win) => !win.isClosed())
      .map(async (win) => {
        const name = win.label();
        try {
          await saveAndLeave(win, cfg);
        } catch (error) {
          over(win, name, codeOf(error) === "ETIMEDOUT" ? "late" : "failed");
          throw error;
        }
        over(win, name, "saved");
      }),
  );
  const failed = results.flatMap((result): unknown[] =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failed.length === 1) throw failed[0];
  if (failed.length) throw new AggregateError(failed, "Documents could not be saved");
}
