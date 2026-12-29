// A server that is connected to when something is first asked of it, and again
// after the connection was lost. Reading goes on then. A file that was being
// written cannot be taken up again, and its program is told at its next write.
import type { OpenedFile, OpenWays } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";

export interface Link<L> {
  /** The connection, made if there is none. */
  get(): Promise<L>;
  /** Asks the server. `again`: asking twice does no harm, so that a connection
   *  that turns out to be lost is made anew at once. */
  ask<T>(work: (link: L) => Promise<T>, again?: boolean): Promise<T>;
  close(): Promise<void>;
}

const LATE = "ETIMEDOUT";

export function keepLink<L>(options: {
  connect(): Promise<L>;
  isOver(link: L): boolean;
  end(link: L): Promise<unknown>;
  /** A failure as every program here knows it. */
  meaning(error: unknown): unknown;
}): Link<L> {
  let link: Promise<L> | null = null;
  let isClosed = false;
  const get = async (): Promise<L> => {
    for (;;) {
      if (isClosed) throw new YoreError("It is no longer connected", "ENOTCONN");
      const mine = (link ??= options.connect());
      try {
        const now = await mine;
        if (!options.isOver(now)) return now;
        // (Whoever comes first makes the next one.)
        if (link === mine) link = null;
      } catch (error) {
        if (link === mine) link = null;
        throw options.meaning(error);
      }
    }
  };
  const ask = async <T>(work: (link: L) => Promise<T>, again = false): Promise<T> => {
    const now = await get();
    try {
      return await work(now);
    } catch (thrown) {
      const error = options.meaning(thrown);
      const isLate = error instanceof YoreError && error.code === LATE;
      if (again && options.isOver(now) && !isLate) return ask(work);
      throw error;
    }
  };
  return {
    get,
    ask,
    async close() {
      isClosed = true;
      const now = await link?.catch(() => null);
      if (now && !options.isOver(now)) await options.end(now);
    },
  };
}

/** A file as the server has it open. */
export interface RemoteFile {
  /** As it was when it was opened. */
  readonly size: number;
  readonly modifiedAt: number;
  read(at: number, count: number): Promise<Uint8Array>;
  write(at: number, bytes: Uint8Array): Promise<void>;
  resize(length: number): Promise<void>;
  setModified(at: number): Promise<void>;
  /** Has the server put it on its disk. */
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** Where an open file is now: its name may change, or go. */
export interface Place {
  path: string;
  isGone: boolean;
}

/** Opens the file at `place`, and opens it anew where its connection was lost.
 *  `open` is given the ways the first time only. */
export async function keepOpen<L>(
  link: Link<L>,
  isOver: (link: L) => boolean,
  meaning: (error: unknown) => unknown,
  place: Place,
  ways: OpenWays,
  open: (link: L, path: string, ways: OpenWays) => Promise<RemoteFile>,
): Promise<OpenedFile> {
  let on: L | null = null;
  let file = await link.ask((now) => {
    on = now;
    return open(now, place.path, ways);
  }, ways.create !== "new");
  const isLost = () => on === null || isOver(on);
  const held = async (): Promise<RemoteFile> => {
    if (!isLost()) return file;
    if (ways.write || place.isGone)
      throw new YoreError("The connection was lost while the file was open", "EIO");
    const now = await link.get();
    const again = await open(now, place.path, { read: true, write: false });
    if (again.size !== file.size || again.modifiedAt !== file.modifiedAt) {
      void again.close().catch(() => {});
      throw new YoreError("The file has been replaced. Open it again", "ESTALE");
    }
    [file, on] = [again, now];
    return file;
  };
  const doing = async <T>(work: (file: RemoteFile) => Promise<T>): Promise<T> => {
    try {
      return await work(await held());
    } catch (error) {
      throw meaning(error);
    }
  };
  return {
    size: file.size,
    read: (from, count) => doing((each) => each.read(from, count)),
    write: (to, bytes) => doing((each) => each.write(to, bytes)),
    resize: (length) => doing((each) => each.resize(length)),
    // What was written is on the server; only who asks waits for its disk.
    settle: (asked) => (asked ? doing((each) => each.flush()) : Promise.resolve()),
    setModified: (at) => doing((each) => each.setModified(at)),
    async close() {
      // With its connection it was closed, too.
      if (isLost()) {
        if (ways.write) throw new YoreError("The connection was lost", "EIO");
        return;
      }
      await file.close().catch((error: unknown) => {
        throw meaning(error);
      });
    },
  };
}
