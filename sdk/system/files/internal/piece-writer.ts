// Files that are written on another computer piece by piece, each one sent as it
// is written. So nothing is held whole on the way, and an error comes at the
// piece that could not be kept, where every program hears it: Linux drops the
// errors of a close.

import type { CopySteps } from "../../../platform/copy-steps.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  byteLengthOf,
  checkOffset,
  type FileWriter,
  type LiveWriterRegistry,
} from "./open-write.ts";

/** How much goes in one write. */
export const PIECE_BYTES = 1024 * 1024;

/** What is to be written. */
export interface PieceWriterAsk {
  /** Go on from the end of what is there; else what is there is replaced. */
  readonly append: boolean;
  /** How long it will be, or null for a file that grows. */
  readonly size: number | null;
  /** What the file is, without its content: its type, its mime, its creator. */
  readonly record: Readonly<Record<string, unknown>>;
}

/** One file being written there. After an error only `drop` is called. */
export interface PieceWriter {
  /** How long the file is so far. */
  readonly size: number;
  /** Resolves when all of it is kept there. */
  write(bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Cuts the file, but not what was there before: that is only replaced.
   *  Absent: it can only grow there. */
  truncate?(size: number): Promise<void>;
  /** The file is whole. A file that it replaces is there as it was until now.
   *  Its record says the size that computer has. */
  finish(): Promise<object>;
  /** Gives up: what it was to replace stays, and no part of it is left where a
   *  whole file would be. Never throws, also after `finish`. */
  drop(): Promise<void>;
}

/** A file read in parts, or one that is here. */
export type PieceSource =
  | Blob
  | {
      readonly size: number;
      read(offset: number, length: number): Promise<Uint8Array>;
      close(): Promise<void>;
    };

/** The longest file that is taken from another computer whole. */
export const MAX_FAR_BYTES = 1024 * 1024 * 1024;

/** The length another computer says a file has, or an error when no file has
 *  such a one. */
export function statedSize(size: unknown, path: string): number {
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
    throw new YoreError(`The size of ${path} is not known there`, "EIO");
  return size;
}

export const closeSource = (source: PieceSource): Promise<void> =>
  source instanceof Blob ? Promise.resolve() : source.close();

/** A file that is read for a copy: it says what is read of it, and is read no
 *  further once the copy is to stop. */
export function watchedSource(source: PieceSource, steps: CopySteps): PieceSource {
  if (!steps.isWatched) return source;
  const read = async (at: number, count: number) =>
    source instanceof Blob
      ? new Uint8Array(await source.slice(at, at + count).arrayBuffer())
      : source.read(at, count);
  return {
    size: source.size,
    read: async (at, count) => {
      steps.goOn();
      const bytes = await read(at, count);
      steps.copied(bytes.length);
      return bytes;
    },
    close: () => closeSource(source),
  };
}

/** The first `size` bytes of a file. */
const startOf = (source: PieceSource, size: number): PieceSource =>
  source instanceof Blob
    ? source.slice(0, size)
    : { size, read: (at, count) => source.read(at, count), close: () => source.close() };

/** Gives all of a file to `write`, a piece at a time, and closes it: exactly as
 *  many bytes as it said it has, or an error. */
export async function pour(
  source: PieceSource,
  write: (bytes: Uint8Array<ArrayBuffer>, at: number) => Promise<void>,
): Promise<void> {
  const { size } = source;
  try {
    for (let at = 0; at < size; ) {
      const count = Math.min(PIECE_BYTES, size - at);
      const bytes =
        source instanceof Blob
          ? new Uint8Array(await source.slice(at, at + count).arrayBuffer())
          : await source.read(at, count);
      if (bytes.length === 0)
        throw new YoreError(`Only ${String(at)} of ${String(size)} bytes could be read`, "EIO");
      if (bytes.length > count)
        throw new YoreError(`More than ${String(size)} bytes came of a file that long`, "EIO");
      await write(bytes as Uint8Array<ArrayBuffer>, at);
      at += bytes.length;
    }
  } finally {
    await closeSource(source);
  }
}

/** Writes a file whole through `writer`, which is done with then. */
export async function writeWhole(writer: PieceWriter, content: PieceSource): Promise<object> {
  try {
    await pour(content, (bytes) => writer.write(bytes));
    return await writer.finish();
  } catch (error) {
    await writer.drop();
    throw error;
  }
}

const over = new WeakSet();
/** Whether a growing file failed and was given up: unlike one that is kept here
 *  when it is closed, there is nothing to try again. */
export const isOver = (writer: object): boolean => over.has(writer);

/** The growing file of `Files.openWrite`, written through to where it is. */
export async function writeThrough(
  path: string,
  {
    from,
    open,
    read,
    changed,
    registry,
  }: {
    /** The size to go on from, or null to begin anew. */
    from: number | null;
    open: (append: boolean) => Promise<PieceWriter | null>;
    /** What is there now. */
    read: () => Promise<PieceSource>;
    /** The file is another one now. */
    changed: (record: object) => void;
    registry: LiveWriterRegistry;
  },
): Promise<FileWriter | null> {
  // One that goes on is opened there when something is written: a guest opens
  // every file so, also the ones it only reads.
  let to = from === null ? await open(false) : null;
  if (from === null && !to) return null;
  /** How much of it is the file that was there. */
  let old = from ?? 0;
  let failure: { error: unknown } | null = null;
  let closing: Promise<void> | null = null;

  const begin = async (append: boolean): Promise<PieceWriter> => {
    const opened = await open(append);
    if (opened) return opened;
    throw new YoreError(`${path} can only be written whole there`, "ENOTSUP");
  };
  // One after another, in the order they were asked for. After an error the
  // file is not what its writer thinks, and every further call says so.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const run = queue.then(async () => {
      if (failure) throw failure.error;
      try {
        await work();
      } catch (error) {
        failure = { error };
        over.add(writer);
        end();
        await to?.drop();
        throw error;
      }
    });
    queue = run.catch(() => {});
    return run;
  };
  const guard = () => {
    if (closing) throw new YoreError("The file was closed", "EBADF");
  };
  const end = () => {
    if (registry.get(path) === writer) registry.delete(path);
  };

  const writer: FileWriter = {
    path,
    get size() {
      return to?.size ?? from ?? 0;
    },
    async write(data) {
      guard();
      if (byteLengthOf(data) === 0) return;
      await inTurn(async () => {
        const file = (to ??= await begin(true));
        if (data instanceof Blob) {
          await pour(data, (bytes) => file.write(bytes));
          return;
        }
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        for (let at = 0; at < bytes.length; at += PIECE_BYTES)
          await file.write(bytes.subarray(at, at + PIECE_BYTES));
      });
    },
    async truncate(size) {
      guard();
      // A size that is none is a mistake of the caller's; the file is as it was.
      if (!Number.isSafeInteger(size) || size < 0 || size > writer.size)
        throw new RangeError(`${path} cannot be cut to ${String(size)} bytes`);
      await inTurn(async () => {
        if (size === writer.size) return;
        if (size === 0 || size < old) {
          // The file that was there stays until the shorter one is whole.
          await to?.drop();
          to = null;
          const anew = (to = await begin(false));
          old = 0;
          if (size > 0) await pour(startOf(await read(), size), (bytes) => anew.write(bytes));
          return;
        }
        const file = (to ??= await begin(true));
        if (!file.truncate) throw new YoreError(`${path} cannot be cut there`, "ENOTSUP");
        await file.truncate(size);
      });
    },
    async writeAt(offset, data) {
      guard();
      checkOffset(offset);
      if (offset !== writer.size)
        throw new YoreError(`${path} can only be written at its end there`, "ENOTSUP");
      await writer.write(data);
    },
    async flush() {
      guard();
      await inTurn(() => Promise.resolve()); // each piece is kept already
    },
    sync: () => writer.flush(), // (the rest is the other computer's)
    close() {
      return (closing ??= inTurn(async () => {
        if (to) changed(await to.finish());
      }).finally(end));
    },
    abort() {
      return (closing ??= queue.then(async () => {
        await to?.drop();
        end();
      }));
    },
  };
  registry.set(path, writer);
  return writer;
}
