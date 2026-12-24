// The calls of a server that does many at once in the folders it shares, and
// holds nothing of them in memory (yore-share): how many a disk that does not
// answer may keep. Every one keeps a thread of the process for as long as it
// hangs, and without a limit one disk would soon have them all.
//
// - In one folder at most `AT_ONCE` are under way. The others wait, in order.
// - A call that has been under way for `silentMs` without a sign is given up:
//   the machine gets an error. It keeps its place until it ends. Nobody hears
//   what comes of it, and it begins nothing more (`turn.next`).
// - One that waits is given up when nothing has ended in the folder for that
//   long, or after `stuckMs` when the folder is stuck. It never begins.
// - After a call that changes something was given up, no other begins to change
//   anything there until it has ended: so what is late can't land on top of
//   something newer. (Reading goes on, in the places that are left. It does not
//   make the changes wait longer.)
// - What lets go of a file (`stays`) is done in any case, however late.
//
// A server that holds what is written, and stores it later, needs an order:
// folder-queues.ts.
import { FOLDER_TIMES, FolderSilent, touch, type FolderTimes, type Turn } from "./folder-queues.ts";

/** How many threads one folder may keep. The process has 64 (yore-launch.c). */
export const AT_ONCE = 8;

export interface CallTurn extends Turn {
  /** Says that a part is done. Fails when nobody waits for the call any more:
   *  to be asked before each step that changes or opens something. */
  next(): void;
  /** Takes places for up to `wanted` things more to be done at once, and answers
   *  how many there were. They are the call's until it ends. */
  more(wanted: number): number;
}

export interface CallKind {
  /** It changes something in the folder. */
  readonly changes?: boolean;
  /** It is done even when it was given up. */
  readonly stays?: boolean;
  /** It may take long without a sign (`storeMs`). */
  readonly isLong?: boolean;
}

export interface FolderCallsOptions {
  readonly times?: Partial<FolderTimes>;
  /** Hears when a folder does not answer, and when it answers again. */
  readonly onStuck?: (folder: string, isStuck: boolean) => void;
}

class Call implements CallTurn {
  /** Its machine has got an error. */
  isLate = false;
  /** It is under way, and has given no sign for too long. */
  isSilent = false;
  /** How many places it has; none before it begins. */
  places = 0;
  #clock: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly folder: Folder,
    readonly kind: CallKind,
    /** How long it may be under way without a sign. */
    readonly ms: number,
    /** (Keeps its own errors.) */
    readonly work: (call: Call) => Promise<void>,
    readonly refuse: () => void,
  ) {}

  get isGivenUp(): boolean {
    return this.isLate && !this.kind.stays;
  }

  going(): void {
    if (this.isGivenUp || !this.places) return;
    this.isSilent = false;
    this.wait(this.ms);
    this.folder.tell();
  }

  next(): void {
    if (this.isGivenUp) throw new FolderSilent(this.folder.path);
    this.going();
  }

  more(wanted: number): number {
    const got = Math.max(0, Math.min(wanted, AT_ONCE - this.folder.taken));
    this.places += got;
    return got;
  }

  /** Gives it up in `ms` from now. */
  wait(ms: number): void {
    clearTimeout(this.#clock);
    this.#clock = setTimeout(() => {
      this.isSilent = this.places > 0;
      if (!this.isLate) this.refuse();
      this.isLate = true;
      this.folder.late(this);
    }, ms);
  }

  rest(): void {
    clearTimeout(this.#clock);
  }
}

class Folder {
  waiting: Call[] = [];
  readonly under = new Set<Call>();
  #isStuck = false;

  constructor(
    readonly path: string,
    readonly said: (folder: string, isStuck: boolean) => void,
  ) {}

  /** Places that are not free. */
  get taken(): number {
    let taken = 0;
    for (const { places } of this.under) taken += places;
    return taken;
  }

  get isStuck(): boolean {
    return this.#isStuck;
  }

  /** What was given up here may still change something. */
  get mayChange(): boolean {
    return [...this.under].some(({ isSilent, kind }) => isSilent && kind.changes);
  }

  late(call: Call): void {
    if (!call.places && !call.kind.stays) this.leave(call);
    this.tell();
  }

  /** It waits no more. */
  leave(call: Call): void {
    this.waiting = this.waiting.filter((each) => each !== call);
  }

  tell(): void {
    const isStuck = [...this.under].some(({ isSilent }) => isSilent);
    if (isStuck === this.#isStuck) return;
    this.#isStuck = isStuck;
    this.said(this.path, isStuck);
  }
}

export class FolderCalls {
  /** Those in which something is under way, or waits. */
  readonly #folders = new Map<string, Folder>();
  readonly #times: FolderTimes;
  readonly #said: (folder: string, isStuck: boolean) => void;

  constructor(options: FolderCallsOptions = {}) {
    this.#times = { ...FOLDER_TIMES, ...options.times };
    this.#said = options.onStuck ?? (() => {});
  }

  /** Does a machine's call in the shared folder `path`. Fails with FolderSilent
   *  when it is given up. */
  run<T>(path: string, kind: CallKind, work: (turn: CallTurn) => Promise<T>): Promise<T> {
    const { silentMs, storeMs, stuckMs, most } = this.#times;
    const folder = this.#folders.get(path) ?? new Folder(path, this.#said);
    const { isStuck, waiting } = folder;
    if (isStuck && !kind.stays && waiting.filter(({ isLate }) => !isLate).length >= most)
      return Promise.reject(new FolderSilent(path));
    this.#folders.set(path, folder);
    return new Promise<T>((resolve, reject) => {
      const call = new Call(
        folder,
        kind,
        kind.isLong ? storeMs : silentMs,
        async (turn) => {
          // (Once it is given up, neither says anything any more.)
          try {
            resolve(await work(turn));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        () => {
          reject(new FolderSilent(path));
        },
      );
      folder.waiting.push(call);
      call.wait(isStuck ? stuckMs : silentMs);
      this.#begin();
    });
  }

  /** Begins whatever may. */
  #begin(): void {
    for (const folder of [...this.#folders.values()])
      for (const call of folder.waiting) {
        if (folder.taken >= AT_ONCE) break;
        if (call.kind.changes && this.#mayChange(folder.path)) continue;
        folder.leave(call);
        folder.under.add(call);
        call.places = 1;
        call.wait(call.ms);
        void Promise.resolve()
          .then(() => call.work(call))
          .then(() => {
            this.#ended(folder, call);
          });
      }
  }

  #ended(folder: Folder, call: Call): void {
    call.rest();
    folder.under.delete(call);
    folder.tell();
    // (Others that go on do not help one that waits for a change to end.)
    const isHeld = this.#mayChange(folder.path);
    for (const each of folder.waiting)
      if (!each.isLate && !(isHeld && each.kind.changes)) each.wait(this.#times.silentMs);
    if (!folder.under.size && !folder.waiting.length) this.#folders.delete(folder.path);
    this.#begin();
  }

  /** (A file can be reached through two folders, when one is in the other.) */
  #mayChange(path: string): boolean {
    return [...this.#folders.values()].some(
      (folder) => folder.mayChange && touch([path], [folder.path]),
    );
  }
}
