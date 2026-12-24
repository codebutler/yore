// When what another computer writes to a shared folder goes into the user's
// file: the rule of the AppleShare and the SMB server for machines.
//
// Both keep the bytes of a file that is open for writing in memory and store
// the file as a whole. A program may save a document and keep it open for
// hours, and the machine may be switched off meanwhile, so this does not wait
// for the close:
//
// - A file is stored once nothing more was written for `quietMs`, and every
//   `latestMs` at the latest while writing goes on. Until the first of these,
//   it is "being written": it may be half of what the program means to write.
// - When the connection ends, what was not stored is stored first, and the
//   user hears of the files that were still being written, and of those whose
//   new contents are in a file beside them (below).
// - What the file held before is kept where the user can get it back
//   (`keepOld`) before something takes its place that the other computer did
//   not finish. Where it can't be kept, the new contents go into a file beside
//   it whose name says so, until the other computer closes the file
//   (beside-file.ts: only while it is as the server left it).
// - A file that was emptied and not written to since is not stored until it is
//   closed: programs empty a file just before they write it anew.
// - What could not be stored stays in memory and is tried again every
//   `retryMs`; the next write is refused with the reason, and the user is told.
//
// A machine may also save again to an older file, one from before this run of
// the server (made-by-machine.ts). More holds for these (`isOlder`):
//
// - The file stays as it was while a save goes on: until the writing pauses, or
//   the file is closed, the new contents go into the file beside it.
// - Its old contents are kept before the first byte is taken, or it is refused.
// - A save that gets too long for the file's history is refused at that write.
//   What a pause let into the file goes again, and the old contents are back.
//
// Once the user has changed a file, older or not, it is the user's. What the
// machine had sent stays beside it, and the machine is refused, at the close at
// the latest.
//
// A save may pause, and go on at the file's start to write a header. So what a file
// held before a save is what it had when it was opened, or when it was emptied
// again, or when nothing was written for `sameSaveMs`: the history counts so too.
//
// A pause can't be told from the end of a save. If the page goes down after one
// in the middle, the first part stands in the file, and what an older file had
// is in its history.

import { QUIET_MS } from "../../files/internal/versions-policy.ts";
import { staysInHistory } from "./made-by-machine.ts";

export interface StoreTimes {
  readonly quietMs: number;
  readonly latestMs: number;
  readonly retryMs: number;
  readonly sameSaveMs: number;
}
export const STORE_TIMES: StoreTimes = {
  quietMs: 2000,
  latestMs: 10_000,
  retryMs: 5000,
  sameSaveMs: QUIET_MS,
};

/** One open file's bytes, as far as this rule is concerned. */
export class HeldFile {
  /** Written to since it was last stored. */
  dirty = false;
  /** Still being written, for all one can tell. */
  writing = false;
  /** When the writing last paused. */
  pausedAt = 0;
  /** Emptied and not written to since. */
  emptied = false;
  /** Its newest contents are in the file beside it. */
  isBeside = false;
  /** Why it could not be stored. */
  refused: Error | null = null;
  /** Why this opening stores no more. */
  over: Error | null = null;
  /** An older file's contents before the save that goes on now. */
  old: Blob | null = null;
  /** That save has reached the file itself. */
  isInPlace = false;

  /** `hasOld`: the stored file has contents from before the save that goes on.
   *  `isOlder`: the file is from before this run of the server. */
  constructor(
    public hasOld: boolean,
    readonly isOlder = false,
  ) {}
}

/** Whether what is held for a file is lost if nothing more is stored, and the
 *  user has not heard of it. */
export const isUnsaved = ({ dirty, isBeside, refused }: HeldFile): boolean =>
  (dirty || isBeside) && !refused;

/** An error with a code that the servers know from the filesystem's. */
const refusal = (code: "EACCES" | "ENOSPC", text: string): Error =>
  Object.assign(new Error(`${code}: ${text}`), { code });

/** What the user is told. */
export interface HeldNotice {
  readonly title: string;
  readonly text: string;
}

/** The server's part. Everything here is called in turn with the server's own
 *  calls (`later`), and finds and checks the user's file anew each time. */
export interface HeldServer<Open> {
  /** Runs `work`, which is about `open`, after the calls that came before it. */
  later(open: Open, work: () => Promise<void>): Promise<void>;
  /** Puts what is held into the user's file, whole. */
  store(open: Open): Promise<void>;
  /** Puts it into the file beside that one, which it makes if need be, and
   *  answers that one's name. */
  storeBeside(open: Open): Promise<string>;
  /** Removes that file, unless the user has moved or changed it. */
  removeBeside(open: Open): Promise<void>;
  /** Keeps what the user's file has now where the user can get it back; false
   *  where that can't be done. */
  keepOld(open: Open): Promise<boolean>;
  /** Whether the user has changed the file since a machine stored it. */
  isUsers(open: Open): Promise<boolean>;
  /** The bytes held: how many, a copy of them, and others in their place. */
  size(open: Open): number;
  copy(open: Open): Blob;
  replace(open: Open, bytes: Uint8Array<ArrayBuffer>): void;
  /** Which file it is, and what the user calls it. */
  about(open: Open): { readonly id: unknown; readonly name: string };
  isFull(error: unknown): boolean;
  warn(line: string): void;
  tell(notice: HeldNotice): void;
}

export class HeldWrites<Open extends { readonly held: HeldFile }> {
  readonly #server: HeldServer<Open>;
  readonly #times: StoreTimes;
  /** Files being written: since when, and when they are due. */
  readonly #due = new Map<
    Open,
    { readonly since: number; readonly timer: ReturnType<typeof setTimeout> }
  >();
  /** Files whose connection ended while they were being written, by id. */
  readonly #cutShort = new Map<unknown, string>();

  constructor(server: HeldServer<Open>, times: Partial<StoreTimes> = {}) {
    this.#server = server;
    this.#times = { ...STORE_TIMES, ...times };
  }

  /** Asked before the other computer's bytes are taken: it changes the file from
   *  `from` on, and makes it `length` long. Fails where it may not. */
  async mayTake(open: Open, from: number, length: number): Promise<void> {
    const { held } = open;
    if (held.over) throw held.over;
    await this.mustBeStored(open);
    if (!held.dirty && (await this.#server.isUsers(open))) throw await this.#leaveToUser(open);
    if (this.#isNewSave(open, from, length)) {
      held.hasOld = true;
      held.old = null;
      held.isInPlace = false;
    }
    if (!held.isOlder) return;
    const { name } = this.#server.about(open);
    if (!staysInHistory(length)) throw await this.#giveUp(open);
    if (held.dirty) return;
    if (held.hasOld && !(await this.#keepOld(open)))
      throw refusal("EACCES", `the old contents of ${name} can't be kept`);
    held.old ??= this.#server.copy(open);
  }

  /** Whether a change begins to write anew what the file has: the save before is
   *  over then, and is old contents like others. */
  #isNewSave(open: Open, from: number, length: number): boolean {
    const { held } = open;
    if (held.dirty || held.isBeside || from >= this.#server.size(open)) return false;
    return length === 0 || (!held.writing && Date.now() - held.pausedAt > this.#times.sameSaveMs);
  }

  /** Bytes were written. */
  wrote(open: Open): void {
    open.held.emptied = false;
    this.#changed(open);
  }

  /** The file was made longer or shorter. */
  resized(open: Open, from: number, to: number): void {
    if (to === 0 && from > 0) open.held.emptied = true;
    this.#changed(open);
  }

  #changed(open: Open): void {
    const { held } = open;
    held.dirty = held.writing = true;
    const now = Date.now();
    const since = this.#due.get(open)?.since ?? now;
    const left = since + this.#times.latestMs - now;
    if (this.#times.quietMs <= left) this.#wait(open, since, this.#times.quietMs, true);
    else this.#wait(open, since, left, false);
  }

  #wait(open: Open, since: number, wait: number, isQuiet: boolean): void {
    clearTimeout(this.#due.get(open)?.timer);
    const timer = setTimeout(
      () => {
        void this.#server.later(open, async () => {
          // A write that waited in front of this one has set another clock: the
          // writing goes on.
          await this.storeOpen(open, isQuiet && this.#due.get(open)?.timer === timer);
        });
      },
      Math.max(0, wait),
    );
    this.#due.set(open, { since, timer });
  }

  #forget(open: Open): void {
    clearTimeout(this.#due.get(open)?.timer);
    this.#due.delete(open);
  }

  /** Nothing is stored by the clock any more. */
  stop(): void {
    for (const open of this.#due.keys()) this.#forget(open);
  }

  /** Stores an open file's bytes; `isQuiet` says that its writing seems to be
   *  over. What can't be stored stays held; the answer says why it can't. */
  async storeOpen(open: Open, isQuiet = false): Promise<Error | null> {
    const { held } = open;
    if (held.over) return held.over;
    if (held.emptied) {
      this.#forget(open);
      return null;
    }
    // (An older file's save lies beside it until it pauses.)
    if (held.dirty || (isQuiet && held.isOlder && held.isBeside)) {
      try {
        await this.#storeUnfinished(open, isQuiet);
      } catch (error) {
        const isNews = held.refused === null;
        const refused = error instanceof Error ? error : new Error(String(error));
        held.refused = refused;
        if (isNews) this.notStored(open, error);
        this.#wait(open, Date.now(), this.#times.retryMs, true);
        return refused;
      }
    }
    this.#forget(open);
    const over = this.#over(open);
    if (over) return over;
    if (isQuiet) {
      held.writing = false;
      held.pausedAt = Date.now();
    } else if (held.writing) this.#wait(open, Date.now(), this.#times.quietMs, true);
    return null;
  }

  /** Refuses more for a file whose last bytes could not be stored, unless they
   *  can be now: the program on the other computer has to hear of it. */
  async mustBeStored(open: Open): Promise<void> {
    if (open.held.refused === null) return;
    const refused = await this.storeOpen(open);
    if (refused) throw refused;
  }

  /** The end of an open file; `isFinished` when the other computer closed it.
   *  Fails when its bytes could not be stored. They are not held after. */
  async end(open: Open, isFinished: boolean): Promise<void> {
    this.#forget(open);
    const { held } = open;
    const { id, name } = this.#server.about(open);
    try {
      if (held.over) {
        if (held.isInPlace) await this.#putBack(open);
      } else if (isFinished) {
        if ((held.dirty || held.isBeside) && (await this.#server.isUsers(open)))
          await this.#leaveToUser(open);
        else if (held.dirty || held.isBeside) {
          if (held.emptied && held.hasOld) await this.#keepOld(open);
          await this.#storeInPlace(open);
          this.#cutShort.delete(id);
        }
      } else if (held.emptied) {
        this.#server.warn(`${name} was emptied but not written again: it stays as it was`);
      } else {
        if (held.dirty) await this.#storeUnfinished(open, false);
        // One left beside the file has to be spoken of as well: the file itself
        // still has the old contents.
        if (!this.#over(open) && (held.writing || held.isBeside)) this.#cutShort.set(id, name);
      }
    } catch (error) {
      if (held.refused === null) this.notStored(open, error);
      throw error;
    } finally {
      held.dirty = held.writing = held.isBeside = false;
      held.old = null;
    }
    if (held.over) throw held.over;
  }

  /** Why the save is over, asked again after a store, which may have ended it. */
  #over(open: Open): Error | null {
    return open.held.over;
  }

  async #storeUnfinished(open: Open, isQuiet: boolean): Promise<void> {
    const { held } = open;
    if (await this.#server.isUsers(open)) {
      await this.#leaveToUser(open);
      return;
    }
    if (held.hasOld && ((held.isOlder && !isQuiet) || !(await this.#keepOld(open)))) {
      // (Also when that fails half way: the close clears it away.)
      held.isBeside = true;
      await this.#server.storeBeside(open);
    } else {
      await this.#storeInPlace(open);
      held.hasOld = false;
    }
    held.dirty = false;
    held.refused = null;
  }

  /** The user has changed the file, which is the user's now: what is held goes
   *  beside it and stays there. Answers why nothing more is taken. */
  async #leaveToUser(open: Open): Promise<Error> {
    const { held } = open;
    const { name } = this.#server.about(open);
    if (this.#server.size(open) > 0 && (held.dirty || held.isBeside)) {
      held.isBeside = true;
      const beside = await this.#server.storeBeside(open);
      this.#server.tell({
        title: "File Changed Here",
        text: `What the machine saved is in ${quoted(beside)}.`,
      });
    }
    // (`isBeside` stays: the file beside it is not cleared away.)
    held.dirty = held.writing = held.isInPlace = false;
    held.refused = null;
    this.#forget(open);
    return (held.over = refusal("EACCES", `${name} was changed here`));
  }

  /** The save has become too long for the file's history: none of it stays.
   *  Answers why nothing more is taken. */
  async #giveUp(open: Open): Promise<Error> {
    const { held } = open;
    const { name } = this.#server.about(open);
    this.#forget(open);
    held.dirty = held.writing = held.emptied = false;
    held.over = refusal("ENOSPC", `${name} would be too large to save again`);
    if (held.old) this.#server.replace(open, new Uint8Array(await held.old.arrayBuffer()));
    if (held.isInPlace) await this.#putBack(open).catch(() => {});
    if (held.isBeside) await this.#clearBeside(open);
    this.#server.warn(held.over.message);
    this.#server.tell({
      title: "File Too Large",
      text: `${quoted(name)} was not saved. Save it under a new name.`,
    });
    return held.over;
  }

  /** Stores the old contents again. Tried once more at the end if it fails. */
  async #putBack(open: Open): Promise<void> {
    try {
      if (!(await this.#server.isUsers(open))) {
        await this.#keepOld(open);
        await this.#server.store(open);
      }
      open.held.isInPlace = false;
    } catch (error) {
      this.#server.warn(
        `the old contents of ${this.#server.about(open).name} are only in its history: ${reason(error)}`,
      );
      throw error;
    }
  }

  async #storeInPlace(open: Open): Promise<void> {
    await this.#server.store(open);
    open.held.isInPlace = open.held.isOlder;
    // The file itself is stored: that is what counts.
    if (open.held.isBeside) await this.#clearBeside(open);
  }

  async #clearBeside(open: Open): Promise<void> {
    open.held.isBeside = false;
    try {
      await this.#server.removeBeside(open);
    } catch (error) {
      this.#server.warn(
        `the unfinished copy of ${this.#server.about(open).name} could not be removed: ${reason(error)}`,
      );
    }
  }

  async #keepOld(open: Open): Promise<boolean> {
    try {
      return await this.#server.keepOld(open);
    } catch (error) {
      this.#server.warn(
        `the old contents of ${this.#server.about(open).name} could not be kept: ${reason(error)}`,
      );
      return false;
    }
  }

  notStored(open: Open, error: unknown): void {
    const { name } = this.#server.about(open);
    this.#server.warn(`could not store ${name}: ${reason(error)}`);
    this.#server.tell(
      this.#server.isFull(error)
        ? {
            title: "Storage Full",
            text: `${quoted(name)} was not saved. Delete files to make room.`,
          }
        : {
            title: "Not Saved",
            text: `${quoted(name)} was not saved. Save it again on the machine.`,
          },
    );
  }

  /** Tells the user, once, of the files whose writing was cut short. */
  tellCutShort(): void {
    const [first, ...others] = this.#cutShort.values();
    this.#cutShort.clear();
    if (first === undefined) return;
    this.#server.warn(
      `the connection ended while these were being written: ${[first, ...others].join(", ")}`,
    );
    const files = others.length
      ? `${quoted(first)} and ${String(others.length)} more`
      : quoted(first);
    this.#server.tell({ title: "Unfinished File", text: `${files} may be incomplete.` });
  }
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const MOST_LETTERS = 40;
export const quoted = (name: string): string =>
  `“${name.length > MOST_LETTERS ? `${name.slice(0, MOST_LETTERS)}…` : name}”`;

/** The free name for the file beside `name`: "Letter (incomplete).txt". */
export async function besideName(
  name: string,
  isTaken: (name: string) => Promise<boolean>,
): Promise<string> {
  const dot = name.lastIndexOf(".");
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const free = `${stem} (incomplete${n > 1 ? ` ${String(n)}` : ""})${ending}`;
    if (!(await isTaken(free))) return free;
  }
}
