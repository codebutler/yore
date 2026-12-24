// Files a neighbor sends in pieces, until they are whole. What has come is kept
// in a folder of our own, apart from the shared ones; the file in its place
// there is empty while the rest is on its way, and is exchanged for the whole
// one at the end. A file that never gets that far leaves nothing behind.
//
// Only that very empty file is ever taken away: the record it was made as, not
// changed since, and with nothing in it. It is looked at, moved aside, and
// looked at again there, as anybody here may write into it in between. A note
// kept with it says where it belongs, so that what a crash leaves aside is put
// back at the next start (`restore`).

import { YoreError } from "../../../std/errors.ts";
import { base64ToBytes } from "../../../std/internal/base64.ts";
import type { FileEntry, FileWriter } from "../../files.ts";
import { MAX_BYTES, MAX_FILE_BYTES, MAX_LABEL, MAX_PART_BYTES } from "./protocol.ts";
import { NOT_FILES } from "./remote-content.ts";
import type { Share, StrangerRoom } from "./strangers.ts";

/** What may be on its way at once: of one neighbor, of all, and of all who are
 *  not known, so that these leave some for the others. */
const OF_ONE = 4;
const OF_ALL = 16;
const OF_STRANGERS = 12;
/** How long the next piece of a file is waited for. */
const IDLE_MS = 60_000;
/** How long an empty file may be filled by the neighbor that made it: Linux
 *  makes a file first and writes it then. */
const EMPTY_MS = 10 * 60_000;
const MAX_EMPTY = 1000;
/** Room is set aside for a growing file in steps, and what has come is stored
 *  in them: a disk may take the longer for each time the longer a file is. */
const STEP = 32 * 1024 * 1024;
/** How many pieces of one file may wait for the one before them. */
const WAITING = 8;
/** The most a text may be: it is read whole when it opens. */
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
/** Kinds whose content is bytes; a file of any other holds words. */
const BYTE_KINDS = new Set(["file", "image", "movie", "music"]);

type Entry = Pick<FileEntry, "id" | "type" | "size" | "modifiedAt" | "body" | "path" | "name">;

/** What an arrival needs of the filesystem. */
export interface ArrivalFiles {
  stat(path: string): Promise<Entry | null>;
  list(path: string): Promise<Entry[]>;
  readBlob(path: string): Promise<Blob>;
  openWrite(path: string, opts: { mime: string; deferPersistence: true }): Promise<FileWriter>;
  write(path: string, record: NewFile): Promise<Entry>;
  patch(path: string, partial: object): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  renameById(
    id: string,
    to: { parentId: string; name: string; overwrite: boolean },
  ): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  /** What is in the way of keeping so many bytes, or null. */
  storageQuotaShortfall(bytes: number): Promise<string | null>;
}

interface NewFile {
  type: string;
  body: string;
  size?: number;
  creator?: string;
}

/** One request as it came over the wire; none of it is trusted. */
interface Piece {
  id?: unknown;
  at?: unknown;
  bytes?: unknown;
  size?: unknown;
  grows?: unknown;
  type?: unknown;
  mime?: unknown;
  creator?: unknown;
  text?: unknown;
  end?: unknown;
  drop?: unknown;
}

/** An empty file made for a neighbor, as the record it was then. */
interface Placeholder {
  readonly id: string;
  readonly modifiedAt: number;
}

/** What is known of a file from its first request on, before there is
 *  anything to await. */
interface Claim {
  readonly who: string;
  readonly peer: string;
  readonly target: string;
  /** What it said it is long; null for one that grows. */
  readonly size: number | null;
  /** How long it may be. */
  limit: number;
  /** It is from somebody who is not known. */
  isStrange: boolean;
  /** Its share of the room for people who are not known; null: it has none. */
  share: Share | null;
  /** How long it may get in the room that is set aside for it. */
  room: number;
  /** How much of it has come, and of that is stored. */
  got: number;
  stored: number;
  gone: boolean;
}

interface Arrival {
  readonly claim: Claim;
  /** Its files in our folder, without what tells them apart. */
  readonly kept: string;
  readonly type: string;
  readonly creator?: string;
  readonly placeholder: Placeholder;
  readonly writer: FileWriter;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Its pieces, one after another. */
  turn: Promise<unknown>;
  waiting: number;
}

const fault = (code: string) => new YoreError(code, code);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Whether a record says that nothing is in it; one that does not say how long
 *  it is may hold anything. */
function saysEmpty(entry: Entry): boolean {
  return entry.type !== "folder" && entry.size === 0 && !entry.body;
}

/** A file system says that a name is taken in a message, with or without a
 *  code. */
function isTaken(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === "EEXIST" || (typeof message === "string" && message.startsWith("EEXIST"));
}

export class Arrivals {
  readonly #files: ArrivalFiles;
  readonly #folder: () => string;
  readonly #strangers: Pick<StrangerRoom, "take">;
  readonly #now: () => number;
  /** Every file on its way, by neighbor and id, from its first request on. */
  readonly #claims = new Map<string, Claim>();
  readonly #arriving = new Map<string, Arrival>();
  /** Empty files a neighbor made itself, which it may still fill. */
  readonly #made = new Map<string, { who: string; empty: Placeholder; until: number }>();
  #ready: Promise<void> | null = null;

  constructor(
    files: ArrivalFiles,
    folder: () => string,
    strangers: Pick<StrangerRoom, "take">,
    now = () => performance.now(),
  ) {
    this.#files = files;
    this.#folder = folder;
    this.#strangers = strangers;
    this.#now = now;
  }

  /** Makes the empty file that `who` asked for, and returns its id; it may fill
   *  it later. */
  async makeEmpty(who: string, target: string, file: Omit<NewFile, "body">): Promise<string> {
    if (this.#isTaken(target)) throw fault("EEXIST");
    const empty = await this.#place(target, { ...file, body: "", size: 0 });
    const now = this.#now();
    for (const [path, { until }] of this.#made)
      if (until <= now || this.#made.size >= MAX_EMPTY) this.#made.delete(path);
    this.#made.set(target, { who, empty, until: now + EMPTY_MS });
    return empty.id;
  }

  /** Takes one request about the file for `target`. `may` throws unless the
   *  neighbor may still write there, and says whether it is one that is known. */
  async take(
    who: string,
    peer: string,
    target: string,
    payload: unknown,
    may: () => Promise<boolean>,
  ): Promise<{ at: number } | { size: number }> {
    const piece = (payload && typeof payload === "object" ? payload : {}) as Piece;
    const { id, at, bytes } = piece;
    if (
      typeof id !== "string" ||
      !/^[\da-f]{16,64}$/.test(id) ||
      !isCount(at) ||
      typeof bytes !== "string" ||
      bytes.length > Math.ceil(MAX_PART_BYTES / 3) * 4
    )
      throw fault("EINVAL");
    const key = `${who} ${id}`;
    const arrival = this.#arriving.get(key);
    if (!arrival) {
      if (at !== 0 || bytes !== "" || piece.end || piece.drop) throw fault("ESTALE");
      // Its place, its name and its room are taken here, before anything is
      // waited for: another request could come in between.
      const claim = this.#claim(key, who, peer, target, piece);
      try {
        await this.#begin(key, claim, piece, may);
      } finally {
        if (!this.#arriving.has(key)) {
          this.#claims.delete(key);
          claim.share?.free();
        }
      }
      return { at: 0 };
    }
    if (arrival.claim.target !== target) throw fault("EINVAL");
    if (arrival.waiting >= WAITING) throw fault("EBUSY");
    arrival.waiting++;
    const turn = arrival.turn.then(() => {
      arrival.waiting--;
      return this.#next(key, arrival, { piece, at, bytes }, may);
    });
    arrival.turn = turn.catch(() => {});
    return turn;
  }

  /** Drops what a connection that is gone was sending. */
  forget(peer: string): void {
    this.#dropAll((claim) => claim.peer === peer);
  }

  /** Drops everything. */
  clear(): void {
    this.#made.clear();
    this.#dropAll(() => true);
  }

  /** Puts back what a crash left aside, and removes the rest of what was on its
   *  way then. Once for each start, before anything arrives. */
  restore(): Promise<void> {
    return (this.#ready ??= this.#restore().catch((error: unknown) => {
      this.#ready = null;
      throw error;
    }));
  }

  #dropAll(which: (claim: Claim) => boolean): void {
    for (const claim of this.#claims.values()) if (which(claim)) claim.gone = true;
    for (const [key, arrival] of this.#arriving)
      if (which(arrival.claim)) void arrival.turn.then(() => this.#drop(key, arrival));
  }

  #isTaken(target: string): boolean {
    return [...this.#claims.values()].some((claim) => claim.target === target);
  }

  #claim(key: string, who: string, peer: string, target: string, piece: Piece): Claim {
    const { size, grows, type } = piece;
    if (NOT_FILES.has(type)) throw fault("EINVAL");
    if (grows === true ? size !== undefined : !isCount(size)) throw fault("EINVAL");
    if (isCount(size) && size > MAX_FILE_BYTES) throw fault("EFBIG");
    const theirs = [...this.#claims.values()].filter((claim) => claim.who === who);
    if (this.#claims.has(key)) throw fault("ESTALE");
    if (theirs.length >= OF_ONE || this.#claims.size >= OF_ALL) throw fault("EBUSY");
    if (this.#isTaken(target)) throw fault("EEXIST");
    const known = isCount(size) ? size : null;
    const claim: Claim = {
      who,
      peer,
      target,
      size: known,
      limit: MAX_FILE_BYTES,
      isStrange: false,
      share: null,
      room: known ?? STEP,
      got: 0,
      stored: 0,
      gone: false,
    };
    this.#claims.set(key, claim);
    return claim;
  }

  /** What is announced and not stored yet. */
  #announced(): number {
    let bytes = 0;
    for (const { room, stored } of this.#claims.values()) bytes += room - stored;
    return bytes;
  }

  /** Throws unless all that is announced finds room. */
  async #checkRoom(): Promise<void> {
    if ((await this.#files.storageQuotaShortfall(this.#announced())) !== null)
      throw fault("ENOSPC");
  }

  async #begin(
    key: string,
    claim: Claim,
    piece: Piece,
    may: () => Promise<boolean>,
  ): Promise<void> {
    const { who, target } = claim;
    const { type, mime, creator } = piece;
    if (!(await may())) {
      claim.isStrange = true;
      const strange = [...this.#claims.values()].filter((other) => other.isStrange);
      if (strange.length > OF_STRANGERS) throw fault("EBUSY");
      claim.limit = MAX_BYTES;
      claim.room = claim.size ?? MAX_BYTES;
      if (claim.room > claim.limit) throw fault("EFBIG");
      claim.share = await this.#strangers.take(claim.room);
    }
    await this.restore();
    // A small file is not worth asking for; writing it fails soon enough.
    if (claim.size === null || this.#announced() > STEP) await this.#checkRoom();
    const made = this.#made.get(target);
    let placeholder = made?.who === who && made.until > this.#now() ? made.empty : null;
    const there = await this.#files.stat(target);
    if (placeholder && !(there && this.#isUnchanged(there, placeholder))) placeholder = null;
    if (there && !placeholder) throw fault("EEXIST");
    const isBytes = typeof type === "string" && BYTE_KINDS.has(type);
    const isText = piece.text === true && typeof type === "string" && !isBytes;
    const kept = `${this.#folder()}/${crypto.randomUUID()}`;
    const writer = await this.#files.openWrite(`${kept}.part`, {
      mime:
        typeof mime === "string" && mime.length <= MAX_LABEL && /^[\w.+-]+\/[\w.+-]+$/.test(mime)
          ? mime
          : "application/octet-stream",
      deferPersistence: true,
    });
    try {
      // The name is taken, and Linux finds the file it is writing.
      await may();
      placeholder ??= await this.#place(target, { type: "file", body: "", size: 0 });
      this.#made.delete(target);
      const arrival: Arrival = {
        claim,
        kept,
        type: (isText && type.length <= MAX_LABEL) || isBytes ? type : "file",
        ...(typeof creator === "string" && creator.length <= MAX_LABEL ? { creator } : {}),
        placeholder,
        writer,
        timer: undefined,
        turn: Promise.resolve(),
        waiting: 0,
      };
      this.#arriving.set(key, arrival);
      try {
        await this.#note(kept, { target, id: placeholder.id });
        if (claim.gone) throw fault("ESTALE");
      } catch (error) {
        await this.#drop(key, arrival);
        throw error;
      }
      this.#wait(key, arrival);
    } catch (error) {
      await this.#discard(kept, writer);
      throw error;
    }
  }

  async #next(
    key: string,
    arrival: Arrival,
    { piece, at, bytes }: { piece: Piece; at: number; bytes: string },
    may: () => Promise<boolean>,
  ): Promise<{ at: number } | { size: number }> {
    const { claim, writer } = arrival;
    if (claim.gone) throw fault("ESTALE");
    clearTimeout(arrival.timer);
    try {
      if (piece.drop) throw fault("ECANCELED");
      // Known when it began, and not any more.
      if (!(await may()) && !claim.share) throw fault("EACCES");
      if (at !== writer.size) throw fault("ESTALE");
      const part = base64ToBytes(bytes);
      if (part.length > MAX_PART_BYTES) throw fault("EINVAL");
      const long = at + part.length;
      if (long > (claim.size ?? claim.limit)) throw fault("EFBIG");
      if (long > claim.room) {
        claim.room = Math.min(claim.limit, claim.room + STEP);
        await this.#checkRoom();
      }
      if (part.length) await writer.write(part);
      claim.got = writer.size;
      if (claim.got - claim.stored >= STEP) {
        await writer.flush();
        claim.stored = claim.got;
      }
      if (piece.end) {
        // All of it, by what it said at the start and by what it says now.
        if (piece.size !== claim.got || (claim.size ?? claim.got) !== claim.got) throw fault("EIO");
        return await this.#finish(key, arrival, may);
      }
      this.#wait(key, arrival);
      return { at: claim.got };
    } catch (error) {
      await this.#drop(key, arrival);
      throw error;
    }
  }

  async #finish(
    key: string,
    arrival: Arrival,
    may: () => Promise<boolean>,
  ): Promise<{ size: number }> {
    const { claim, kept, type, creator, writer, placeholder } = arrival;
    const { target, got: size } = claim;
    const files = this.#files;
    const part = `${kept}.part`;
    await writer.close();
    const all = await files.readBlob(part);
    if (all.size !== size) throw fault("EIO");
    const says = { type, ...(creator === undefined ? {} : { creator }) };
    let whole = part;
    // Kept with its history from now on, as any file is.
    if (BYTE_KINDS.has(type)) await files.patch(part, { ...says, versioning: true });
    else {
      whole = `${kept}.text`;
      await files.write(whole, { ...says, body: await wordsOf(all) });
    }
    const parentId = (await files.stat(folderOf(target)))?.id;
    const id = (await files.stat(whole))?.id;
    if (!parentId || !id) throw fault("ENOENT");
    await may();
    await claim.share?.kept(id, target, size);
    await this.#takeAway(kept, target, placeholder);
    try {
      // Never over a file that came to be there meanwhile.
      await files.renameById(id, { parentId, name: nameOf(target), overwrite: false });
    } catch (error) {
      throw isTaken(error) ? fault("EEXIST") : error;
    }
    this.#end(key, arrival);
    const stored = (await files.readBlob(target)).size;
    await this.#clean(kept);
    if (stored !== size) throw fault("EIO");
    return { size: stored };
  }

  /** Makes an empty file, never over another one. */
  async #place(target: string, file: NewFile): Promise<Placeholder> {
    const files = this.#files;
    await this.restore();
    const parentId = (await files.stat(folderOf(target)))?.id;
    if (!parentId) throw fault("ENOENT");
    const aside = `${this.#folder()}/${crypto.randomUUID()}.new`;
    const { id } = await files.write(aside, file);
    if (!id) throw fault("EIO");
    try {
      await files.renameById(id, { parentId, name: nameOf(target), overwrite: false });
    } catch (error) {
      await files.remove(aside).catch(() => {});
      throw isTaken(error) ? fault("EEXIST") : error;
    }
    const there = await files.stat(target);
    // Whatever is there by now, only this very record is ours.
    const { modifiedAt } = there?.id === id ? there : {};
    return { id, modifiedAt: modifiedAt ?? NaN };
  }

  #isUnchanged(there: Entry, placeholder: Placeholder): boolean {
    return (
      there.id === placeholder.id && there.modifiedAt === placeholder.modifiedAt && saysEmpty(there)
    );
  }

  /** Takes the empty file away from `target`; throws, with whatever is there
   *  left there, when it is not that file any more. */
  async #takeAway(kept: string, target: string, placeholder: Placeholder): Promise<void> {
    const files = this.#files;
    const there = await files.stat(target);
    if (!there) return; // the user removed it
    if (!this.#isUnchanged(there, placeholder)) throw fault("EEXIST");
    const folder = (await files.stat(this.#folder()))?.id;
    if (!folder) throw fault("EIO");
    const aside = `${kept}.aside`;
    await files.renameById(placeholder.id, {
      parentId: folder,
      name: nameOf(aside),
      overwrite: false,
    });
    if (await this.#isEmpty(aside)) {
      await files.remove(aside);
      return;
    }
    await this.#putBack(aside, target);
    throw fault("EEXIST");
  }

  async #isEmpty(path: string): Promise<boolean> {
    const entry = await this.#files.stat(path);
    if (!entry || entry.type === "folder") return false;
    return !entry.body && (await this.#files.readBlob(path)).size === 0;
  }

  /** Puts a file back where it was, or beside what is there now. */
  async #putBack(aside: string, target: string): Promise<void> {
    const files = this.#files;
    const id = (await files.stat(aside))?.id;
    if (!id) return;
    const folder = folderOf(target);
    let parentId = (await files.stat(folder))?.id;
    if (!parentId) {
      await files.mkdir(folder);
      parentId = (await files.stat(folder))?.id;
    }
    if (!parentId) throw fault("ENOENT");
    const name = nameOf(target);
    const dot = name.lastIndexOf(".");
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let count = 1; ; count++) {
      const free = count === 1 ? name : `${stem} ${String(count)}${ending}`;
      try {
        await files.renameById(id, { parentId, name: free, overwrite: false });
        return;
      } catch (error) {
        if (!isTaken(error) || count > 1000) throw error;
      }
    }
  }

  #wait(key: string, arrival: Arrival): void {
    arrival.timer = setTimeout(() => {
      arrival.turn = arrival.turn.then(() => this.#drop(key, arrival));
    }, IDLE_MS);
  }

  #end(key: string, arrival: Arrival): void {
    arrival.claim.gone = true;
    clearTimeout(arrival.timer);
    this.#arriving.delete(key);
    this.#claims.delete(key);
    arrival.claim.share?.free();
  }

  async #drop(key: string, arrival: Arrival): Promise<void> {
    if (this.#arriving.get(key) !== arrival) return;
    const { kept, writer, placeholder, claim } = arrival;
    clearTimeout(arrival.timer);
    claim.gone = true;
    try {
      // The empty file that was to be exchanged, and nothing else.
      await this.#takeAway(kept, claim.target, placeholder).catch(() => {});
      await this.#discard(kept, writer);
    } finally {
      this.#end(key, arrival); // its name is free only now
    }
  }

  async #discard(kept: string, writer: FileWriter): Promise<void> {
    // Nothing of it is worth storing first.
    await writer.truncate(0).catch(() => {});
    await writer.close().catch(() => {});
    await this.#clean(kept);
  }

  /** Removes our own files of one arrival. What is aside stays, with its note:
   *  it could not be put back, and is at the next start. */
  async #clean(kept: string): Promise<void> {
    const files = this.#files;
    const aside = await files.stat(`${kept}.aside`).catch(() => null);
    for (const ending of aside ? [".part", ".text"] : [".part", ".text", ".note"])
      await files.remove(kept + ending).catch(() => {});
  }

  async #note(kept: string, note: { target: string; id: string }): Promise<void> {
    await this.#files.write(`${kept}.note`, { type: "file", body: JSON.stringify(note) });
  }

  async #restore(): Promise<void> {
    const files = this.#files;
    const folder = this.#folder();
    if (!(await files.stat(folder))) {
      await files.mkdir(folder);
      return;
    }
    const entries = await files.list(folder);
    for (const { name } of entries) {
      if (!name?.endsWith(".note")) continue;
      const kept = `${folder}/${name.slice(0, -".note".length)}`;
      const note = await this.#readNote(`${kept}.note`);
      if (!note) continue;
      const { target, id } = note;
      if (await files.stat(`${kept}.aside`)) {
        if (await this.#isEmpty(`${kept}.aside`)) await files.remove(`${kept}.aside`);
        else await this.#putBack(`${kept}.aside`, target);
      }
      // The empty file that was to be exchanged.
      if ((await files.stat(target))?.id === id && (await this.#isEmpty(target)))
        await files.remove(target);
    }
    for (const { name } of await files.list(folder))
      if (name && /\.(part|text|note|new)$/.test(name)) await files.remove(`${folder}/${name}`);
  }

  async #readNote(path: string): Promise<{ target: string; id: unknown } | null> {
    try {
      const text = await (await this.#files.readBlob(path)).text();
      const { target, id } = JSON.parse(text) as { target?: unknown; id?: unknown };
      return typeof target === "string" ? { target, id } : null;
    } catch {
      return null;
    }
  }
}

/** The words in what came as text; bytes that are none are refused, as the
 *  file would not be the same. */
async function wordsOf(content: Blob): Promise<string> {
  if (content.size > MAX_TEXT_BYTES) throw fault("EFBIG");
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const text = decoder.decode(await content.arrayBuffer());
    // Words that begin so would be read as a data URL.
    if (!text.startsWith("data:")) return text;
  } catch {
    /* not text */
  }
  throw fault("EINVAL");
}
