// Files a neighbor sends in pieces, until they are whole. What has come is kept
// apart from the shared folders; a file there is empty while the rest of it is
// on its way, and is filled at once when all of it is here. One that never gets
// that far is removed.

import { YoreError } from "../../../std/errors.ts";
import { base64ToBytes } from "../../../std/internal/base64.ts";
import type { FileWriter } from "../../files.ts";
import { MAX_FILE_BYTES, MAX_PART_BYTES } from "./protocol.ts";

/** What may be on its way at once, of one neighbor and of all. */
const OF_ONE = 4;
const OF_ALL = 16;
/** How long the next piece of a file is waited for. */
const IDLE_MS = 60_000;
/** The most a text may be: it is read whole when it opens. */
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
/** Kinds whose content is bytes; a file of any other holds words. */
const BYTE_KINDS = new Set(["file", "image", "movie", "music"]);

/** What an arrival needs of the filesystem. */
export interface ArrivalFiles {
  stat(path: string): Promise<{ size?: number; modifiedAt?: number } | null>;
  openWrite(path: string, opts: { mime: string }): Promise<FileWriter>;
  readText(path: string): Promise<string>;
  write(path: string, record: { type: string; body: string; creator?: string }): Promise<unknown>;
  patch(path: string, partial: { type: string; creator?: string }): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  move(from: string, to: string): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  /** What is in the way of keeping so many bytes, or null. */
  shortfall(bytes: number): Promise<string | null>;
}

/** One piece as it came over the wire; none of it is trusted. */
interface Piece {
  id?: unknown;
  at?: unknown;
  bytes?: unknown;
  size?: unknown;
  type?: unknown;
  mime?: unknown;
  creator?: unknown;
  text?: unknown;
  end?: unknown;
  drop?: unknown;
}

interface Arrival {
  readonly who: string;
  readonly peer: string;
  readonly target: string;
  readonly kept: string;
  readonly type: string;
  readonly creator?: string;
  readonly writer: FileWriter;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Its pieces, one after another. */
  turn: Promise<unknown>;
  gone: boolean;
}

const fault = (code: string) => new YoreError(code, code);

export class Arrivals {
  readonly #files: ArrivalFiles;
  readonly #folder: () => string;
  readonly #arriving = new Map<string, Arrival>();
  /** Empty files a neighbor made, which it may still fill: Linux makes a file
   *  first and writes it then. */
  readonly #empty = new Map<string, string>();
  #opening = 0;
  #swept: Promise<void> | null = null;

  constructor(files: ArrivalFiles, folder: () => string) {
    this.#files = files;
    this.#folder = folder;
  }

  /** `who` made an empty file. */
  made(who: string, path: string): void {
    if (this.#empty.size > 1000) this.#empty.clear();
    this.#empty.set(path, who);
  }

  /** Takes a piece of the file for `target`. `may` throws unless the neighbor
   *  may still write there. */
  async take(
    who: string,
    peer: string,
    target: string,
    payload: unknown,
    may: () => Promise<void>,
  ): Promise<{ at: number } | { size: number }> {
    const piece = (payload && typeof payload === "object" ? payload : {}) as Piece;
    const { id, at, bytes } = piece;
    if (
      typeof id !== "string" ||
      !/^[\da-f]{16,64}$/.test(id) ||
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      typeof bytes !== "string" ||
      bytes.length > Math.ceil(MAX_PART_BYTES / 3) * 4
    )
      throw fault("EINVAL");
    const key = `${who} ${id}`;
    const arrival = this.#arriving.get(key);
    if (!arrival) {
      if (at !== 0 || bytes !== "" || piece.end || piece.drop) throw fault("ESTALE");
      await may();
      await this.#begin(key, who, peer, target, piece, may);
      return { at: 0 };
    }
    if (arrival.target !== target) throw fault("EINVAL");
    const turn = arrival.turn.then(async () => {
      if (arrival.gone) throw fault("ESTALE");
      clearTimeout(arrival.timer);
      try {
        if (piece.drop) throw fault("ECANCELED");
        await may();
        const { writer } = arrival;
        if (at !== writer.size) throw fault("ESTALE");
        const part = base64ToBytes(bytes);
        if (part.length > MAX_PART_BYTES) throw fault("EINVAL");
        if (at + part.length > MAX_FILE_BYTES) throw fault("EFBIG");
        if (part.length) await writer.write(part);
        if (piece.end) return await this.#finish(key, arrival, may);
        this.#wait(key, arrival);
        return { at: writer.size };
      } catch (error) {
        await this.#drop(key, arrival);
        throw error;
      }
    });
    arrival.turn = turn.catch(() => {});
    return turn;
  }

  /** Drops what a connection that is gone was sending. */
  forget(peer: string): void {
    this.#dropAll((arrival) => arrival.peer === peer);
  }

  /** Drops everything. */
  clear(): void {
    this.#empty.clear();
    this.#dropAll(() => true);
  }

  #dropAll(which: (arrival: Arrival) => boolean): void {
    for (const [key, arrival] of this.#arriving)
      if (which(arrival)) void arrival.turn.then(() => this.#drop(key, arrival));
  }

  async #begin(
    key: string,
    who: string,
    peer: string,
    target: string,
    piece: Piece,
    may: () => Promise<void>,
  ): Promise<void> {
    const theirs = [...this.#arriving.values()].filter((one) => one.who === who).length;
    if (theirs + this.#opening >= OF_ONE || this.#arriving.size + this.#opening >= OF_ALL)
      throw fault("EBUSY");
    this.#opening++;
    try {
      const { size, type, mime, creator } = piece;
      if (size !== undefined) {
        if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
          throw fault("EINVAL");
        if (size > MAX_FILE_BYTES) throw fault("EFBIG");
        if (size > 0 && (await this.#files.shortfall(size)) !== null) throw fault("ENOSPC");
      }
      const there = await this.#files.stat(target);
      if (there && (this.#empty.get(target) !== who || there.size)) throw fault("EEXIST");
      for (const one of this.#arriving.values()) if (one.target === target) throw fault("EEXIST");
      const isText = piece.text === true && typeof type === "string" && !BYTE_KINDS.has(type);
      const isBytes = typeof type === "string" && BYTE_KINDS.has(type);
      await (this.#swept ??= this.#sweep());
      const kept = `${this.#folder()}/${crypto.randomUUID()}`;
      const writer = await this.#files.openWrite(kept, {
        mime:
          typeof mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(mime)
            ? mime
            : "application/octet-stream",
      });
      const arrival: Arrival = {
        who,
        peer,
        target,
        kept,
        type: isText || isBytes ? type : "file",
        ...(typeof creator === "string" ? { creator } : {}),
        writer,
        timer: undefined,
        turn: Promise.resolve(),
        gone: false,
      };
      this.#arriving.set(key, arrival);
      try {
        // The name is taken, and Linux finds the file it is writing.
        if (!there) {
          await may();
          await this.#files.write(target, { type: "file", body: "" });
        }
        this.#empty.delete(target);
        this.#wait(key, arrival);
      } catch (error) {
        await this.#drop(key, arrival);
        throw error;
      }
    } finally {
      this.#opening--;
    }
  }

  async #finish(
    key: string,
    arrival: Arrival,
    may: () => Promise<void>,
  ): Promise<{ size: number }> {
    const { target, kept, type, creator, writer } = arrival;
    const files = this.#files;
    const { size } = writer;
    await writer.close();
    if ((await files.stat(kept))?.size !== size) throw fault("EIO");
    // Filled only while it is still the empty file that was made for it.
    if ((await files.stat(target))?.size) throw fault("EEXIST");
    const says = { type, ...(creator === undefined ? {} : { creator }) };
    await may();
    if (BYTE_KINDS.has(type)) {
      await files.patch(kept, says);
      await files.remove(target).catch(() => {});
      await files.move(kept, target);
    } else {
      if (size > MAX_TEXT_BYTES) throw fault("EFBIG");
      await files.write(target, { ...says, body: await files.readText(kept) });
      await files.remove(kept).catch(() => {});
    }
    arrival.gone = true;
    this.#arriving.delete(key);
    return { size };
  }

  #wait(key: string, arrival: Arrival): void {
    arrival.timer = setTimeout(() => {
      arrival.turn = arrival.turn.then(() => this.#drop(key, arrival));
    }, IDLE_MS);
  }

  async #drop(key: string, arrival: Arrival): Promise<void> {
    if (arrival.gone) return;
    arrival.gone = true;
    clearTimeout(arrival.timer);
    this.#arriving.delete(key);
    const { files, target, kept, writer } = { files: this.#files, ...arrival };
    await writer.abort().catch(() => {});
    await files.remove(kept).catch(() => {});
    // The empty file that was to be filled, and nothing else.
    const there = await files.stat(target).catch(() => null);
    if (there && !there.size) await files.remove(target).catch(() => {});
  }

  /** What was on its way when Yore ended. */
  async #sweep(): Promise<void> {
    const folder = this.#folder();
    await this.#files.remove(folder).catch(() => {});
    await this.#files.mkdir(folder);
  }
}
