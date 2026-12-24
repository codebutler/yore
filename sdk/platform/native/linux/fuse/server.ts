// A file system of our own, answered to the kernel in FUSE's own words (the
// protocol of <linux/fuse.h>, 7.31): requests are read from `/dev/fuse`, one
// a read, and each is answered by one write. What it holds is a `FuseVolume`:
// folders and files read a stretch at a time, and new files written whole.
import { randomUUID } from "node:crypto";
import { mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { YoreError } from "../../../../std/errors.ts";
import { writeAll } from "../../write-all.ts";
import type { WhileSaving } from "../still-saving.ts";
import {
  answerBytes,
  cString,
  EMPTY,
  errnoOf,
  IN_HEADER,
  isName,
  MOST_WRITTEN,
  O_ACCMODE,
  OP,
  ROOT,
  type FuseServer,
} from "./wire.ts";

export interface FuseEntry {
  readonly folder: boolean;
  /** How long it is; null when only reading it tells. */
  readonly size: number | null;
  /** Milliseconds since 1970. */
  readonly modifiedAt: number;
  /** A folder that takes new files. */
  readonly takesFiles?: boolean;
}

/** A new file as a program wrote it. */
export interface WrittenFile {
  readonly length: number;
  /** The bytes from `at`; fewer than `count` only at its end. */
  read(at: number, count: number): Promise<Uint8Array<ArrayBuffer>>;
}

export interface FuseVolume {
  /** Null: there is none. */
  stat(path: string): Promise<FuseEntry | null>;
  list(path: string): Promise<readonly (FuseEntry & { readonly name: string })[]>;
  read(path: string, at: number, count: number): Promise<Uint8Array>;
  /** Puts a new file at `path`; one that is there is never replaced. */
  create(path: string, file: WrittenFile): Promise<void>;
  /** The longest file `create` takes. */
  readonly longest: number;
}

/** How long the kernel may trust an answer, in seconds. */
const TRUST = 1n;

/** A new file until it is closed. */
interface Draft extends WrittenFile {
  path: string;
  length: number;
  /** All of it, on this computer's disk. */
  readonly file: FileHandle;
  /** Its one save, once it is closed. */
  saved: Promise<void> | null;
  /** Whether its close was answered before it was saved. */
  owed: boolean;
  /** Its way back to whoever wrote it, once it could not be saved. */
  back: Promise<void> | null;
  /** How many have it open, and how many of them to write it. */
  users: number;
  writers: number;
  /** A write failed: it is not what its program meant, and goes nowhere. */
  spoilt: Error | null;
}

/** A file as one program has it open. */
interface Handle {
  readonly draft: Draft | null;
  readonly writes: boolean;
}

const utf8 = new TextEncoder();

/** How long a hidden new file waits to be given its real name. */
const NAMED_WITHIN_MS = 10_000;
/** Whether it is one a program saves to first, to give its name when it is
 *  whole (`.goutputstream-…`, `.yore-write-…`, rsync's). */
const isPassing = (path: string): boolean => path.slice(path.lastIndexOf("/") + 1).startsWith(".");

/** An empty file in `folder` that has no name: it is gone with whoever has it
 *  open, also when that is killed. */
async function openNameless(folder: string): Promise<FileHandle> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const name = join(folder, randomUUID());
  const file = await open(name, "wx+", 0o600);
  try {
    await unlink(name);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readFrom(file: FileHandle, at: number, count: number) {
  const bytes = new Uint8Array(count);
  let length = 0;
  while (length < count) {
    const { bytesRead } = await file.read(bytes, length, count - length, at + length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return bytes.subarray(0, length);
}

export function createFuseServer(
  volume: FuseVolume,
  options: {
    /** Writes one whole answer. */
    reply(answer: Uint8Array): void;
    /** Whether a program still has the file at `path` open, to read it even. */
    isOpen(path: string): Promise<boolean>;
    /** Takes a file whose close was answered and that could not be saved
     *  after all: whoever wrote it may have deleted the original. */
    unsent(path: string, file: WrittenFile, error: unknown): Promise<void>;
    /** Runs the save of a file, so that others hear of it. */
    readonly whileSaving?: WhileSaving;
    /** Where new files are until they are saved: a folder on a disk. */
    readonly scratch: string;
    readonly uid: number;
    readonly gid: number;
  },
): FuseServer {
  /** The files the kernel knows, by the number it knows them by. */
  const nodes = new Map<bigint, { path: string; known: bigint }>([
    [ROOT, { path: "/", known: 1n }],
  ]);
  const numbers = new Map<string, bigint>([["/", ROOT]]);
  let nextNode = ROOT + 1n;
  const drafts = new Map<string, Draft>();
  const folders = new Map<bigint, readonly { name: string; node: bigint; folder: boolean }[]>();
  const handles = new Map<bigint, Handle>();
  let nextHandle = 1n;

  const childOf = (folder: string, name: string) =>
    folder === "/" ? `/${name}` : `${folder}/${name}`;
  const pathOf = (node: bigint): string => {
    const known = nodes.get(node);
    if (!known) throw new YoreError("no such node", "ENOENT");
    return known.path;
  };

  /** The number of `path`, which the kernel now knows once more. */
  function remember(path: string): bigint {
    let node = numbers.get(path);
    if (node === undefined) {
      node = nextNode++;
      numbers.set(path, node);
      nodes.set(node, { path, known: 0n });
    }
    const known = nodes.get(node);
    if (known) known.known++;
    return node;
  }

  function forget(node: bigint, times: bigint): void {
    const known = nodes.get(node);
    if (!known || node === ROOT) return;
    known.known -= times;
    if (known.known > 0n) return;
    nodes.delete(node);
    numbers.delete(known.path);
  }

  /** What a folder's listing says a file's number is, known or not. */
  const numberOf = (path: string): bigint => numbers.get(path) ?? 0xffffffffn;

  async function entryAt(path: string): Promise<FuseEntry> {
    const draft = drafts.get(path);
    if (draft) return { folder: false, size: draft.length, modifiedAt: Date.now() };
    const entry = await volume.stat(path);
    if (!entry) throw new YoreError(path, "ENOENT");
    return entry;
  }

  function putAttributes(
    view: DataView,
    at: number,
    node: bigint,
    entry: FuseEntry,
    draft: boolean,
  ) {
    const size = BigInt(entry.folder ? 0 : (entry.size ?? 0));
    const seconds = BigInt(Math.max(0, Math.floor(entry.modifiedAt / 1000)));
    const mode = entry.folder
      ? 0o040000 | (entry.takesFiles ? 0o755 : 0o555)
      : 0o100000 | (draft ? 0o644 : 0o444);
    view.setBigUint64(at, node, true);
    view.setBigUint64(at + 8, size, true);
    view.setBigUint64(at + 16, (size + 511n) / 512n, true);
    for (const time of [24, 32, 40]) view.setBigUint64(at + time, seconds, true);
    view.setUint32(at + 60, mode, true);
    view.setUint32(at + 64, entry.folder ? 2 : 1, true);
    view.setUint32(at + 68, options.uid, true);
    view.setUint32(at + 72, options.gid, true);
    view.setUint32(at + 80, 4096, true);
  }

  function attributes(node: bigint, entry: FuseEntry, draft: boolean): Uint8Array {
    const body = new Uint8Array(104);
    const view = new DataView(body.buffer);
    if (!draft) view.setBigUint64(0, TRUST, true);
    putAttributes(view, 16, node, entry, draft);
    return body;
  }

  function found(path: string, entry: FuseEntry, draft: boolean, room = 0): Uint8Array {
    const node = remember(path);
    const body = new Uint8Array(128 + room);
    const view = new DataView(body.buffer);
    view.setBigUint64(0, node, true);
    if (!draft) {
      view.setBigUint64(16, TRUST, true);
      view.setBigUint64(24, TRUST, true);
    }
    putAttributes(view, 40, node, entry, draft);
    return body;
  }

  /** A file of unknown length is read past what `stat` says of it. */
  const DIRECT_IO = 1;
  function opened(handle: bigint, flags: number): Uint8Array {
    const body = new Uint8Array(16);
    const view = new DataView(body.buffer);
    view.setBigUint64(0, handle, true);
    view.setUint32(8, flags, true);
    return body;
  }

  /** One more has a file open. */
  function hold(draft: Draft | null, writes: boolean): bigint {
    const handle = nextHandle++;
    handles.set(handle, { draft, writes });
    if (draft) draft.users++;
    if (draft && writes) draft.writers++;
    return handle;
  }

  /** Whether it is still to be saved. */
  const isKept = (draft: Draft) => drafts.get(draft.path) === draft && !draft.saved;

  function settle(draft: Draft): Promise<void> {
    draft.saved ??= save(draft);
    return draft.saved;
  }

  async function save(draft: Draft): Promise<void> {
    try {
      if (draft.spoilt) throw draft.spoilt;
      const send = () => volume.create(draft.path, draft);
      await (options.whileSaving?.(draft.path, send) ?? send());
      draft.owed = false;
    } catch (error) {
      await handBack(draft, error);
      throw error;
    } finally {
      drafts.delete(draft.path);
      // It may be on its way back since the end came.
      await draft.back;
      await draft.file.close();
    }
  }

  /** The last who could write it closed it. */
  function closed(draft: Draft): Promise<void> {
    if (!isPassing(draft.path) || draft.spoilt) return settle(draft);
    draft.owed = true;
    setTimeout(() => {
      // Nobody named it: that is its name.
      if (isKept(draft) && isPassing(draft.path) && !draft.writers) settle(draft).catch(() => {});
    }, NAMED_WITHIN_MS);
    return Promise.resolve();
  }

  /** Its writer was told that all is well, and it is not. */
  async function handBack(draft: Draft, error: unknown): Promise<void> {
    // Of a write that failed the program was told.
    if (draft.owed && !draft.spoilt)
      draft.back ??= options.unsent(draft.path, draft, error).catch((failure: unknown) => {
        console.error("[fuse] a file is lost:", draft.path, failure);
      });
    await draft.back;
  }

  /** Gives a new file its real name, and saves it under that. */
  async function rename(from: string, to: string): Promise<void> {
    const draft = drafts.get(from);
    if (!draft || draft.saved) throw new YoreError(from, "EROFS");
    if (drafts.has(to) || (await volume.stat(to))) throw new YoreError(to, "EEXIST");
    drafts.delete(from);
    // This answer says whether it is saved.
    draft.owed = false;
    draft.path = to;
    drafts.set(to, draft);
    try {
      // One that is still written is saved once it is closed.
      if (!draft.writers) await settle(draft);
    } catch (error) {
      forgetPath(from);
      throw error;
    }
    const node = numbers.get(from);
    const known = node === undefined ? undefined : nodes.get(node);
    if (node === undefined || !known) return;
    numbers.delete(from);
    numbers.set(to, node);
    known.path = to;
  }

  /** What was there is not: the kernel asks for its name again. */
  function forgetPath(path: string): void {
    numbers.delete(path);
  }

  async function change(draft: Draft, end: number, make: () => Promise<void>): Promise<void> {
    try {
      if (end > volume.longest) throw new YoreError(draft.path, "EFBIG");
      await make();
    } catch (error) {
      draft.spoilt ??= error instanceof Error ? error : new Error(String(error));
      throw error;
    }
  }

  /** The answer to a request, or null for one that has none. */
  async function answer(
    opcode: number,
    node: bigint,
    body: Uint8Array,
    view: DataView,
  ): Promise<Uint8Array | null> {
    switch (opcode) {
      case OP.INIT: {
        const out = new Uint8Array(64);
        const reply = new DataView(out.buffer);
        const [major, minor] = [view.getUint32(0, true), view.getUint32(4, true)];
        if (major < 7) throw new YoreError("this kernel's FUSE is too old", "ENOTSUP");
        reply.setUint32(0, 7, true);
        reply.setUint32(4, Math.min(31, major > 7 ? 31 : minor), true);
        reply.setUint32(8, view.getUint32(8, true), true);
        // Writes longer than a page.
        const BIG_WRITES = 1 << 5;
        reply.setUint32(12, view.getUint32(12, true) & BIG_WRITES, true);
        reply.setUint16(16, 16, true);
        reply.setUint16(18, 12, true);
        reply.setUint32(20, MOST_WRITTEN, true);
        reply.setUint32(24, 1, true);
        return out;
      }
      case OP.LOOKUP: {
        const path = childOf(pathOf(node), cString(body));
        return found(path, await entryAt(path), drafts.has(path));
      }
      case OP.FORGET:
        forget(node, view.getBigUint64(0, true));
        return null;
      case OP.BATCH_FORGET: {
        const count = view.getUint32(0, true);
        for (let i = 0; i < count; i++)
          forget(view.getBigUint64(8 + i * 16, true), view.getBigUint64(16 + i * 16, true));
        return null;
      }
      case OP.INTERRUPT:
        return null;
      case OP.GETATTR: {
        const path = pathOf(node);
        return attributes(node, await entryAt(path), drafts.has(path));
      }
      case OP.SETATTR: {
        const path = pathOf(node);
        const draft = drafts.get(path);
        const [UID, GID, SIZE] = [2, 4, 8];
        const asked = view.getUint32(0, true);
        // Another computer's file is as it is. A new one may be cut to length;
        // who may do what with it there is theirs to say, so a program that
        // copies permissions and times (mv, cp -p) is not failed over it.
        const theirs =
          (asked & UID && view.getUint32(76, true) !== options.uid) ||
          (asked & GID && view.getUint32(80, true) !== options.gid);
        if (!draft || theirs) throw new YoreError(path, "EPERM");
        const length = Number(view.getBigUint64(16, true));
        if (asked & SIZE) {
          if (draft.saved) throw new YoreError(path, "EROFS");
          await change(draft, length, () => draft.file.truncate(length));
          draft.length = length;
          // With nothing left of it, it begins anew.
          if (length === 0) draft.spoilt = null;
        }
        return attributes(node, await entryAt(path), true);
      }
      case OP.OPEN: {
        const path = pathOf(node);
        const writes = (view.getUint32(0, true) & O_ACCMODE) !== 0;
        const entry = await entryAt(path);
        const draft = drafts.get(path) ?? null;
        if (writes && (!draft || draft.saved)) throw new YoreError(path, "EROFS");
        return opened(hold(draft, writes), entry.size === null ? DIRECT_IO : 0);
      }
      case OP.CREATE: {
        const path = childOf(pathOf(node), cString(body.subarray(16)));
        if (drafts.has(path) || (await volume.stat(path))) throw new YoreError(path, "EEXIST");
        const file = await openNameless(options.scratch);
        const draft: Draft = {
          path,
          length: 0,
          file,
          read: (at, count) => readFrom(file, at, Math.max(0, Math.min(count, draft.length - at))),
          saved: null,
          owed: false,
          back: null,
          users: 0,
          writers: 0,
          spoilt: null,
        };
        drafts.set(path, draft);
        const out = found(path, await entryAt(path), true, 16);
        // (Whoever makes it ends it, whatever they may do with it.)
        out.set(opened(hold(draft, true), 0), 128);
        return out;
      }
      case OP.READ: {
        const path = pathOf(node);
        const at = Number(view.getBigUint64(8, true));
        const count = view.getUint32(16, true);
        const draft = drafts.get(path);
        if (draft) return draft.read(at, count);
        return (await volume.read(path, at, count)).subarray(0, count);
      }
      case OP.WRITE: {
        const draft = handles.get(view.getBigUint64(0, true))?.draft;
        if (!draft || draft.saved) throw new YoreError("not a new file", "EROFS");
        const at = Number(view.getBigUint64(8, true));
        const count = view.getUint32(16, true);
        await change(draft, at + count, () =>
          writeAll(draft.file, body.subarray(40, 40 + count), at),
        );
        draft.length = Math.max(draft.length, at + count);
        const out = new Uint8Array(8);
        new DataView(out.buffer).setUint32(0, count, true);
        return out;
      }
      // Closing it saves it, and says whether that worked. (A shell closes a
      // copy of what it is still to write to: only the last one ends it.)
      case OP.FLUSH: {
        const handle = handles.get(view.getBigUint64(0, true));
        const draft = handle?.draft;
        if (!draft || !handle.writes || !isKept(draft)) return EMPTY;
        // Until it is known to be the last, whoever closes it hears that all
        // is well, and is owed that.
        draft.owed = true;
        if (draft.writers > 1 || (await options.isOpen(draft.path))) return EMPTY;
        if (draft.writers > 1 || !isKept(draft)) return EMPTY;
        draft.owed = false;
        await closed(draft);
        return EMPTY;
      }
      // Nobody hears what the kernel is told when the last of a handle goes.
      case OP.RELEASE: {
        const number = view.getBigUint64(0, true);
        const handle = handles.get(number);
        handles.delete(number);
        const draft = handle?.draft;
        if (!draft) return EMPTY;
        draft.users--;
        if (handle.writes) draft.writers--;
        if (!isKept(draft)) {
          // It was deleted.
          if (!draft.saved && !draft.users) await draft.file.close();
          return EMPTY;
        }
        if (!handle.writes || draft.writers) return EMPTY;
        draft.owed = true;
        await closed(draft).catch(() => {});
        return EMPTY;
      }
      case OP.UNLINK: {
        const path = childOf(pathOf(node), cString(body));
        const draft = drafts.get(path);
        if (!draft || draft.saved) throw new YoreError(path, "EROFS");
        drafts.delete(path);
        forgetPath(path);
        if (!draft.users) await draft.file.close();
        return EMPTY;
      }
      case OP.RENAME:
      case OP.RENAME2: {
        const [head, NOREPLACE] = [opcode === OP.RENAME ? 8 : 16, 1];
        if (opcode === OP.RENAME2 && view.getUint32(8, true) & ~NOREPLACE)
          throw new YoreError("rename", "EINVAL");
        const names = body.subarray(head);
        const from = cString(names);
        const to = cString(names.subarray(utf8.encode(from).length + 1));
        await rename(childOf(pathOf(node), from), childOf(pathOf(view.getBigUint64(0, true)), to));
        return EMPTY;
      }
      case OP.SYMLINK:
      case OP.MKNOD:
      case OP.MKDIR:
      case OP.RMDIR:
      case OP.LINK:
        throw new YoreError("a neighbor takes new files only", "EROFS");
      // A file is saved once, whole, as it is closed: its close says so.
      case OP.FSYNC:
      case OP.FSYNCDIR:
      case OP.ACCESS:
      case OP.DESTROY:
        return EMPTY;
      case OP.STATFS: {
        const out = new Uint8Array(80);
        const reply = new DataView(out.buffer);
        reply.setUint32(40, 4096, true);
        reply.setUint32(44, 255, true);
        reply.setUint32(48, 4096, true);
        return out;
      }
      case OP.OPENDIR: {
        const path = pathOf(node);
        const items = await volume.list(path);
        const handle = nextHandle++;
        folders.set(handle, [
          { name: ".", node, folder: true },
          { name: "..", node, folder: true },
          ...items
            // Whatever another computer calls its files.
            .filter(({ name }) => isName(name))
            .map(({ name, folder }) => ({ name, node: numberOf(childOf(path, name)), folder })),
        ]);
        return opened(handle, 0);
      }
      case OP.READDIR: {
        const items = folders.get(view.getBigUint64(0, true)) ?? [];
        const from = Number(view.getBigUint64(8, true));
        const room = view.getUint32(16, true);
        const out = new Uint8Array(room);
        const reply = new DataView(out.buffer);
        let used = 0;
        for (const [i, item] of items.entries()) {
          if (i < from) continue;
          const name = utf8.encode(item.name);
          const length = (24 + name.length + 7) & ~7;
          if (used + length > room) break;
          reply.setBigUint64(used, item.node, true);
          reply.setBigUint64(used + 8, BigInt(i + 1), true);
          reply.setUint32(used + 16, name.length, true);
          reply.setUint32(used + 20, item.folder ? 4 : 8, true);
          out.set(name, used + 24);
          used += length;
        }
        return out.subarray(0, used);
      }
      case OP.RELEASEDIR:
        folders.delete(view.getBigUint64(0, true));
        return EMPTY;
      default:
        throw new YoreError(`operation ${String(opcode)}`, "ENOSYS");
    }
  }

  const reply = (unique: bigint, error: number, body: Uint8Array) => {
    options.reply(answerBytes(unique, error, body));
  };

  return {
    async finish(within) {
      const late = new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new YoreError("the other computer did not answer", "ETIMEDOUT"));
        }, within);
      });
      late.catch(() => {});
      await Promise.all(
        [...drafts.values()]
          .filter((draft) => draft.owed)
          .map((draft) =>
            Promise.race([settle(draft), late]).catch((error: unknown) => handBack(draft, error)),
          ),
      );
    },
    async serve(request) {
      const head = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const body = request.subarray(IN_HEADER, head.getUint32(0, true));
      const unique = head.getBigUint64(8, true);
      let out: Uint8Array | null;
      try {
        out = await answer(
          head.getUint32(4, true),
          head.getBigUint64(16, true),
          body,
          new DataView(body.buffer, body.byteOffset, body.byteLength),
        );
      } catch (error) {
        reply(unique, errnoOf(error), EMPTY);
        return;
      }
      if (out) reply(unique, 0, out);
    },
  };
}
