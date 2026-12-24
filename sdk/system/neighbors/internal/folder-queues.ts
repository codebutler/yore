// The queues of a server that gives shared folders to machines (the AppleShare
// and the SMB server): one for each folder, so that a disk that does not answer
// any more stops only what is on it. The others go on being read and stored.
//
// - The work on one folder is done one piece at a time, in the order it came.
//   Folders that lie in one another have one queue, since a file can be reached
//   through both.
// - A machine's call (`run`) is given up when its folder has finished nothing
//   for `silentMs`: the machine gets an error. If the call had not begun, it
//   never does. If it had, nobody hears what comes of it, and the folder goes on
//   only when it has ended: work never overlaps, so what is late can't land on
//   top of something newer.
// - While a folder is stuck, new calls are given up after `stuckMs`, and no more
//   than `most` of them wait.
// - What the server does by itself (`later`: storing what is held) is never
//   given up while the server runs. It is done when the disk answers again.
// - The end of a server (`end`) does the last work of all folders side by side.
//   One that finishes nothing for `silentMs` is given up (for `storeMs` while it
//   is storing), and is in the answer: what was held for it is NOT stored. A piece
//   of work that has begun can't be called back, so a server started later waits
//   for it, in that folder only.
// - Who can't wait for the end (`giveUp`) has it at once: what is under way or
//   waits is given up after a moment, as if its folder were silent.

export interface FolderTimes {
  /** How long a folder may finish nothing before its calls are given up. */
  readonly silentMs: number;
  /** The same for the server's own work, which may be a large file: how long it
   *  runs without a sign before the folder counts as stuck. */
  readonly storeMs: number;
  /** How long a new call waits for a folder that is stuck. */
  readonly stuckMs: number;
  /** How many calls may wait for a folder that is stuck. */
  readonly most: number;
}
export const FOLDER_TIMES: FolderTimes = {
  silentMs: 20_000,
  storeMs: 60_000,
  stuckMs: 2000,
  most: 16,
};

/** What a folder that seems to answer still has when nobody waits any more: while
 *  something is under way there, and for its last work when nothing is. */
const [MOMENT_MS, HURRY_MS] = [250, 1000];

/** Why a call was given up: its folder does not answer. */
export class FolderSilent extends Error {
  readonly code = "ETIMEDOUT";
  constructor(readonly folder: string) {
    super(`ETIMEDOUT: ${folder} does not answer`);
  }
}

/** A piece of work, as the work itself sees it. */
export interface Turn {
  /** Nobody waits for it any more. What it would have opened or noted down must
   *  not stay, and it begins nothing more. */
  readonly isGivenUp: boolean;
  /** Says that a part is done: the folder answers. */
  going(): void;
}

/** Work that servers which have ended did not wait for. */
const left = new Set<{ readonly folders: readonly string[]; readonly ended: Promise<void> }>();

const isIn = (folder: string, other: string) =>
  folder === other || folder.startsWith(other === "/" ? other : `${other}/`);
export const touch = (some: readonly string[], others: readonly string[]) =>
  some.some((a) => others.some((b) => isIn(a, b) || isIn(b, a)));
const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

class Piece implements Turn {
  isGivenUp = false;
  hasBegun = false;
  #clock: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly group: Group,
    readonly isCall: boolean,
    /** (Keeps its own errors.) */
    readonly work: (turn: Turn) => Promise<void>,
    /** Hears whether the work was done. */
    readonly ended: (isDone: boolean) => void,
    /** Hears that the folder was silent for too long; null when nobody waits. */
    public late: (() => void) | null,
  ) {}

  going(): void {
    if (!this.isGivenUp) this.group.answered();
  }

  /** Whoever waits for this waits `ms` from now. */
  wait(ms: number): void {
    clearTimeout(this.#clock);
    if (this.late) {
      this.#clock = setTimeout(() => {
        this.isLate();
      }, ms);
    }
  }

  isLate(): void {
    clearTimeout(this.#clock);
    const { late } = this;
    this.late = null;
    if (!late) return;
    if (this.isCall) this.group.giveUp(this);
    late();
  }

  rest(): void {
    clearTimeout(this.#clock);
    this.late = null;
  }
}

/** Folders with one queue. */
class Group {
  /** What is to be done, in order. The first may be under way. */
  #pieces: Piece[] = [];
  #isStuck = false;
  #isOver = false;
  /** Work of earlier servers that has not ended yet: how many pieces. */
  #before = 0;
  #watch: ReturnType<typeof setTimeout> | undefined;
  #underWay: Promise<void> = Promise.resolve();
  /** How long anything here may still be waited for; null while there is time. */
  #most: number | null = null;
  /** The last work is in the queue: nothing comes after it. */
  isEnding = false;

  constructor(
    readonly folders: readonly string[],
    readonly times: FolderTimes,
    readonly said: (folders: readonly string[], isStuck: boolean) => void,
  ) {
    for (const work of left) {
      if (!touch(folders, work.folders)) continue;
      this.#before++;
      this.#stuck(true);
      void work.ended.then(() => {
        this.#before--;
        if (this.#before > 0) return;
        this.answered();
        this.#next();
      });
    }
  }

  get isStuck(): boolean {
    return this.#isStuck;
  }

  /** Calls that are not answered yet. */
  get waiting(): number {
    return this.#pieces.filter(({ isCall, isGivenUp }) => isCall && !isGivenUp).length;
  }

  get isBusy(): boolean {
    return this.#isStuck ? this.waiting > 0 : this.#pieces.length > 0;
  }

  add(piece: Piece): void {
    this.#pieces.push(piece);
    const patience = this.#patience(piece);
    piece.wait(piece.isCall && this.#isStuck ? Math.min(this.times.stuckMs, patience) : patience);
    this.#next();
  }

  /** Something was done here: whoever waits may wait as long again. */
  answered(): void {
    if (this.#isOver) return;
    this.#stuck(false);
    this.#look();
    for (const piece of this.#pieces) piece.wait(this.#patience(piece));
  }

  /** How long whoever waits for a piece waits. The server's own work waits as
   *  long for a file to be stored as storing one may take, or the end would give
   *  up what a slow disk is still taking. */
  #patience(piece: Piece): number {
    if (this.#most !== null) return this.#most;
    const under = this.#pieces[0];
    const isStoring = !this.#isStuck && under?.hasBegun === true && !under.isCall;
    return isStoring && !piece.isCall ? this.times.storeMs : this.times.silentMs;
  }

  /** Nobody waits for it any more: it does not begin, if it has not yet. */
  giveUp(piece: Piece): void {
    piece.isGivenUp = true;
    if (piece.hasBegun) return;
    this.#pieces = this.#pieces.filter((each) => each !== piece);
    piece.ended(false);
  }

  /** Whoever waits here waits no longer than a moment, nor does who comes later. */
  hurry(): void {
    if (this.#isOver || this.#most !== null) return;
    this.#most = this.#isStuck ? 0 : this.#pieces.length ? MOMENT_MS : HURRY_MS;
    for (const piece of this.#pieces) piece.wait(this.#most);
  }

  /** Nothing more begins here. What is under way goes on by itself, and later
   *  servers wait for it. */
  close(): void {
    this.#isOver = true;
    clearTimeout(this.#watch);
    for (const piece of [...this.#pieces]) {
      piece.isLate();
      if (!piece.isGivenUp) this.giveUp(piece);
    }
    const under = this.#pieces[0];
    if (!under) return;
    const work = { folders: this.folders, ended: this.#underWay };
    left.add(work);
    void work.ended.then(() => left.delete(work));
  }

  #next(): void {
    const piece = this.#pieces[0];
    if (!piece || piece.hasBegun || this.#before > 0) return;
    piece.hasBegun = true;
    this.#look();
    if (!piece.isCall)
      for (const each of this.#pieces) if (!each.isCall) each.wait(this.#patience(each));
    this.#underWay = Promise.resolve()
      .then(() => piece.work(piece))
      .then(() => {
        this.#pieces.shift();
        piece.rest();
        this.answered();
        piece.ended(true);
        this.#next();
      });
  }

  /** Watches what is under way. */
  #look(): void {
    clearTimeout(this.#watch);
    const piece = this.#pieces[0];
    if (!piece?.hasBegun) return;
    this.#watch = setTimeout(
      () => {
        this.#stuck(true);
      },
      piece.isCall ? this.times.silentMs : this.times.storeMs,
    );
  }

  #stuck(isStuck: boolean): void {
    if (this.#isStuck === isStuck) return;
    this.#isStuck = isStuck;
    this.said(this.folders, isStuck);
  }
}

export interface FolderQueuesOptions {
  readonly times?: Partial<FolderTimes>;
  /** Hears when folders stop answering, and when they answer again. */
  readonly onStuck?: (folders: readonly string[], isStuck: boolean) => void;
}

/** Work in all folders: `holds` tells what is in the ones whose turn it is. */
export type WorkInEach = (holds: (path: string) => boolean, turn: Turn) => Promise<void>;

export class FolderQueues {
  readonly #groups: readonly Group[];
  readonly #times: FolderTimes;
  #activity = 0;
  #ended: Promise<string[]> | null = null;

  /** `folders`: the paths of all that is shared. */
  constructor(folders: readonly string[], options: FolderQueuesOptions = {}) {
    this.#times = { ...FOLDER_TIMES, ...options.times };
    let together: string[][] = [];
    for (const folder of new Set(folders)) {
      const near = together.filter((others) => touch([folder], others));
      together = together.filter((others) => !near.includes(others));
      together.push([folder, ...near.flat()]);
    }
    // (Not from in here, nor from within a queue, which an error would stop.)
    const said = (folders: readonly string[], isStuck: boolean) => {
      queueMicrotask(() => {
        try {
          options.onStuck?.(folders, isStuck);
        } catch (error) {
          console.error("[folder-queues]", error);
        }
      });
    };
    this.#groups = together.map((each) => new Group(each, this.#times, said));
  }

  /** The folders, those with one queue together. */
  get together(): readonly (readonly string[])[] {
    return this.#groups.map(({ folders }) => folders);
  }

  /** Goes up whenever work comes or ends. */
  get activity(): number {
    return this.#activity;
  }

  /** Whether there is work that will end soon. Of a folder that is stuck, only
   *  the calls that are not answered yet count. */
  get isBusy(): boolean {
    return this.#groups.some((group) => group.isBusy);
  }

  isStuck(folder: string): boolean {
    return this.#of(folder).isStuck;
  }

  /** Does a machine's call after the work that came before it. Fails with
   *  FolderSilent when it is given up. */
  async run<T>(folder: string, work: (turn: Turn) => Promise<T>): Promise<T> {
    const group = this.#of(folder);
    if (group.isEnding || (group.isStuck && group.waiting >= this.#times.most))
      throw new FolderSilent(folder);
    return new Promise<T>((resolve, reject) => {
      this.#add(
        group,
        true,
        async (turn) => {
          // (Once it is given up, neither says anything any more.)
          try {
            resolve(await work(turn));
          } catch (error) {
            reject(asError(error));
          }
        },
        () => {},
        () => {
          reject(new FolderSilent(folder));
        },
      );
    });
  }

  /** Does work of the server's own after the work that came before it. Answers
   *  when it has ended: false when the server ended first, and it was not done.
   *  Fails when the work does. */
  async later(folder: string, work: (turn: Turn) => Promise<void>): Promise<boolean> {
    return this.#later(this.#of(folder), work, null);
  }

  /** Does work of the server's own in all folders, side by side. Answers the
   *  folders that finished nothing for too long: theirs is done when they
   *  answer again. */
  async each(work: WorkInEach): Promise<string[]> {
    // (The end does all there is. It is not done yet, but nor is it lost.)
    if (this.#ended) return this.#ended;
    return (await Promise.all(this.#groups.map((group) => this.#inTime(group, work)))).flat();
  }

  /** The last work of a server, as `each`; nothing is done after it. For the
   *  folders in the answer it has not been done, and no more of it is begun:
   *  before each file, `work` has to look at `turn.isGivenUp`, and after it,
   *  to say `turn.going()`. */
  end(work: WorkInEach): Promise<string[]> {
    this.#ended ??= this.#end(work);
    return this.#ended;
  }

  /** Nobody waits any more: the end, now or later, answers at once. The folders in
   *  which something goes on being under way are in its answer. */
  giveUp(): void {
    for (const group of this.#groups) group.hurry();
  }

  async #end(work: WorkInEach): Promise<string[]> {
    const late = await Promise.all(
      this.#groups.map(async (group) => {
        const late = this.#inTime(group, work);
        group.isEnding = true;
        const folders = await late;
        group.close();
        return folders;
      }),
    );
    return late.flat();
  }

  /** The group's folders, if it was silent for too long before `work` was done. */
  #inTime(group: Group, work: WorkInEach): Promise<readonly string[]> {
    const holds = (path: string) => group.folders.some((folder) => isIn(path, folder));
    return new Promise((resolve) => {
      this.#later(
        group,
        (turn) => work(holds, turn),
        () => {
          resolve(group.folders);
        },
      ).then(
        (isDone) => {
          resolve(isDone ? [] : group.folders);
        },
        // (Its error is told by the work itself. The folder has answered.)
        () => {
          resolve([]);
        },
      );
    });
  }

  #later(
    group: Group,
    work: (turn: Turn) => Promise<void>,
    late: (() => void) | null,
  ): Promise<boolean> {
    if (group.isEnding) return Promise.resolve(false);
    return new Promise<boolean>((resolve, reject) => {
      this.#add(
        group,
        false,
        async (turn) => {
          try {
            await work(turn);
          } catch (error) {
            reject(asError(error));
          }
        },
        resolve,
        late,
      );
    });
  }

  #add(
    group: Group,
    isCall: boolean,
    work: (turn: Turn) => Promise<void>,
    ended: (isDone: boolean) => void,
    late: (() => void) | null,
  ): void {
    this.#activity++;
    const end = (isDone: boolean) => {
      this.#activity++;
      ended(isDone);
    };
    group.add(new Piece(group, isCall, work, end, late));
  }

  #of(folder: string): Group {
    const group = this.#groups.find(({ folders }) => folders.some((each) => isIn(folder, each)));
    if (!group) throw new Error(`${folder} is not in a shared folder`);
    return group;
  }
}
