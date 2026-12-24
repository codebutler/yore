// Another computer's folder as files any program here can work with: read and
// changed in place, a piece at a time. (server.ts is the neighbors', which take
// new files only, whole.)
//
// - A write is answered once the other side has the bytes. So whatever goes
//   wrong is heard by the program that writes, at the write, and nothing waits
//   here to be lost.
// - Every question has a time limit, and a program that is stopped while it
//   waits is let go. A server that is gone is asked again only now and then.
// - What the other side says of its files (names, sizes, times, links) is a
//   stranger's word: a name that is no name is not shown, and a link leads
//   nowhere outside its own folder.
import { YoreError } from "../../../../std/errors.ts";
import { areTwoEntries } from "../../two-entries.ts";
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

export interface FileFacts {
  readonly kind: "file" | "folder" | "link";
  /** How long it is; null when only reading it tells. */
  readonly size: number | null;
  /** Milliseconds since 1970. */
  readonly modifiedAt: number;
  /** Nothing in it can be changed. */
  readonly readOnly?: boolean;
}

/** How a file is opened. */
export interface OpenWays {
  readonly read: boolean;
  readonly write: boolean;
  /** Makes it: "new" refuses one that is there (EEXIST), "any" opens that. */
  readonly create?: "new" | "any";
}

/** A file as one program has it open. Several calls may run at once. */
export interface OpenedFile {
  /** How long it was when it was opened. */
  readonly size: number | null;
  /** Up to `count` bytes; none at its end. */
  read(at: number, count: number, signal: AbortSignal): Promise<Uint8Array>;
  /** Resolves once the other side has them. */
  write(at: number, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  resize(length: number, signal: AbortSignal): Promise<void>;
  /** For a side that keeps what was written only later: sees that it does.
   *  `asked`: a program wants it on the disk, and does not only close it. */
  settle?(asked: boolean, signal: AbortSignal): Promise<void>;
  setModified?(at: number, signal: AbortSignal): Promise<void>;
  close(signal: AbortSignal): Promise<void>;
}

/** What is served. Paths begin with "/", its root. A refusal is an error with
 *  the system's code (ENOENT, EACCES, ENOSPC, …). */
export interface FileVolume {
  /** Null: there is none. */
  stat(path: string, signal: AbortSignal): Promise<FileFacts | null>;
  list(path: string, signal: AbortSignal): Promise<readonly (FileFacts & { name: string })[]>;
  open(path: string, ways: OpenWays, signal: AbortSignal): Promise<OpenedFile>;
  makeFolder(path: string, signal: AbortSignal): Promise<void>;
  /** Refuses one that is not empty (ENOTEMPTY). */
  removeFolder(path: string, signal: AbortSignal): Promise<void>;
  remove(path: string, signal: AbortSignal): Promise<void>;
  /** With `replace`, what is at `to` goes only once `from` has its place. */
  rename(from: string, to: string, replace: boolean, signal: AbortSignal): Promise<void>;
  setModified?(path: string, at: number, signal: AbortSignal): Promise<void>;
  /** Where a link leads: from its own folder, or from the root ("/…"). */
  readLink?(path: string, signal: AbortSignal): Promise<string>;
  /** In bytes. Null is "nobody says", and programs read 0 of 0. */
  space?(signal: AbortSignal): Promise<{ readonly total: number; readonly free: number } | null>;
}

const settled = async (file: OpenedFile, asked: boolean, signal: AbortSignal): Promise<void> => {
  await file.settle?.(asked, signal);
};

export interface Limits {
  /** The longest one question may take, in ms. */
  readonly answer: number;
  /** The same for a whole folder's listing. */
  readonly list: number;
  /** The same for what changes a file's bytes or name. Longer than `answer` only for
   *  one that has to send all of the file, and ends by itself when the other
   *  side says nothing. */
  readonly change: number;
  /** How long a program that is stopped waits for what it had asked. (Not
   *  none: a signal that ends nothing, a clock's or a window's, comes too.) */
  readonly stopped: number;
  /** How long one that did not answer is not asked again. */
  readonly gone: number;
}
const LIMITS: Limits = { answer: 10_000, list: 30_000, change: 10_000, stopped: 1000, gone: 3000 };

/** What an error says when the other side is not there. */
const AWAY = new Set([
  "ETIMEDOUT",
  "ENOTCONN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNREFUSED",
  "ENOTFOUND",
]);
const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "";

/** How long the kernel may trust an answer, in seconds. */
const TRUST = 1n;
/** How long what a listing said of its files is good for one that asks after
 *  each: `ls -l` is one question then. */
const LISTED_MS = 2000;

interface Node {
  path: string;
  /** How often the kernel was told of it. */
  known: bigint;
  /** Its number to programs; it keeps it when it is renamed. */
  readonly number: bigint;
  /** Deleted or replaced, and perhaps still open. */
  isGone: boolean;
  readonly open: Set<Handle>;
  /** Whether others may be in it. */
  isFolder: boolean;
  /** Its length while it is written to: the other side may tell it late. */
  length: number | null;
}

interface Handle {
  readonly file: OpenedFile;
  readonly node: Node;
  readonly writes: boolean;
  /** Why a write of it failed; its close says so too. */
  failed: Error | null;
}

const utf8 = new TextEncoder();
const looksLike = (one: FileFacts, other: FileFacts): boolean =>
  one.kind === other.kind && one.size === other.size && one.modifiedAt === other.modifiedAt;
const childOf = (folder: string, name: string) =>
  folder === "/" ? `/${name}` : `${folder}/${name}`;
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const isWithin = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** The facts, as far as they can be. */
function trusted<T extends FileFacts>(facts: T): T {
  const { size, modifiedAt } = facts;
  const LATEST = 253_402_300_799_000;
  return {
    ...facts,
    size: size !== null && Number.isSafeInteger(size) && size >= 0 ? size : null,
    modifiedAt: modifiedAt > 0 ? Math.min(modifiedAt, LATEST) : 0,
  };
}

/**
 * What the kernel is told of a link at `path` that leads to `target`: the way
 * from its own folder, first up and then only down, never above the root.
 * Null when it leads out. (With an "up" after a name it could: the name may be
 * a link itself, to a place less deep.)
 */
export function linkInside(path: string, target: string): string | null {
  if (!target || target.includes("\0")) return null;
  const here = parentOf(path).split("/").filter(Boolean);
  const there = target.startsWith("/") ? [] : [...here];
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") there.push(part);
    else if (there.pop() === undefined) return null;
  }
  let same = 0;
  while (same < here.length && same < there.length && here[same] === there[same]) same++;
  const way = [...here.slice(same).map(() => ".."), ...there.slice(same)].join("/") || ".";
  return utf8.encode(way).length < 4096 ? way : null;
}

/** 64 bits of a path (FNV-1a), never one of the first few. */
function hashOf(path: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (const byte of utf8.encode(path))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash < 16n ? hash + 16n : hash;
}

export function createFileServer(
  volume: FileVolume,
  options: {
    /** Writes one whole answer. */
    reply(answer: Uint8Array): void;
    readonly uid: number;
    readonly gid: number;
    readonly limits?: Partial<Limits>;
    /** Told when the other side stops answering, and when it does again. */
    there?(isThere: boolean): void;
  },
): FuseServer {
  const limits = { ...LIMITS, ...options.limits };

  // ── Asking the other side ──────────────────────────────────────────────

  /** When it last said anything, and until when it is taken for gone. */
  let heardAt = 0;
  let goneUntil = 0;
  let isThere = true;
  const seen = (now: boolean) => {
    if (now === isThere) return;
    isThere = now;
    options.there?.(now);
  };
  /** One slow answer among others is not a computer that is gone. */
  const noAnswer = (since: number) => {
    if (heardAt >= since) return;
    goneUntil = Date.now() + limits.gone;
    seen(false);
  };
  const gone = () => new YoreError("the other computer does not answer", "EHOSTUNREACH");

  /** Asks, for as long as it may take. What comes later than that is given to
   *  `late`. With `always`, one that is taken for gone is asked too. */
  async function ask<T>(
    stopped: AbortSignal | null,
    question: (signal: AbortSignal) => Promise<T>,
    {
      within = limits.answer,
      late,
      always = false,
    }: { within?: number; late?: (answer: T) => void; always?: boolean } = {},
  ): Promise<T> {
    if (stopped?.aborted) throw new YoreError("stopped", "EINTR");
    const began = Date.now();
    if (!always && began < goneUntil) throw gone();
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const ended = new Promise<never>((_, reject) => {
      const end = (error: YoreError) => {
        reject(error);
        over.abort(error);
      };
      timer = setTimeout(() => {
        noAnswer(began);
        end(new YoreError("the other computer did not answer in time", "ETIMEDOUT"));
      }, within);
      stop = () => {
        end(new YoreError("stopped", "EINTR"));
      };
      stopped?.addEventListener("abort", stop, { once: true });
    });
    const asked = question(over.signal);
    const heard = () => {
      if (over.signal.aborted) return false;
      heardAt = Date.now();
      return true;
    };
    // (A refusal is an answer, too, unless it says that nobody was there to
    // give one. One that was given up fails by itself.)
    asked.then(
      (answer) => {
        seen(true);
        if (heard()) return;
        goneUntil = 0;
        late?.(answer);
      },
      (error: unknown) => {
        if (over.signal.aborted) return;
        if (AWAY.has(codeOf(error))) noAnswer(began);
        else heard();
      },
    );
    try {
      return await Promise.race([asked, ended]);
    } finally {
      clearTimeout(timer);
      stopped?.removeEventListener("abort", stop);
    }
  }

  // ── The files the kernel knows ─────────────────────────────────────────

  const root: Node = {
    path: "/",
    known: 1n,
    number: 1n,
    isGone: false,
    isFolder: true,
    open: new Set(),
    length: null,
  };
  const nodes = new Map<bigint, Node>([[ROOT, root]]);
  const ids = new Map<string, bigint>([["/", ROOT]]);
  const numbers = new Set<bigint>([1n]);
  let nextNode = ROOT + 1n;
  const handles = new Map<bigint, Handle>();
  const folders = new Map<
    bigint,
    readonly { name: string; number: bigint; kind: FileFacts["kind"] }[]
  >();
  let nextHandle = 1n;
  /** What is being closed still, by its path. */
  const closing = new Map<string, Set<Promise<void>>>();

  function nodeOf(id: bigint): Node {
    const node = nodes.get(id);
    if (!node) throw new YoreError("no such node", "ESTALE");
    return node;
  }
  /** Where it is, unless it is nowhere any more. */
  function placeOf(id: bigint): string {
    const node = nodeOf(id);
    if (node.isGone) throw new YoreError(node.path, "ENOENT");
    return node.path;
  }
  const nodeAt = (path: string): Node | undefined => {
    const id = ids.get(path);
    return id === undefined ? undefined : nodes.get(id);
  };

  /** The number of `path`, which the kernel now knows once more. */
  function remember(path: string): { id: bigint; node: Node } {
    let id = ids.get(path);
    let node = id === undefined ? undefined : nodes.get(id);
    if (id === undefined || !node) {
      id = nextNode++;
      let number = hashOf(path);
      // Another that was here and is elsewhere now has kept its own.
      while (numbers.has(number)) number = BigInt.asUintN(64, number + 1n);
      numbers.add(number);
      node = {
        path,
        known: 0n,
        number,
        isGone: false,
        isFolder: false,
        open: new Set(),
        length: null,
      };
      ids.set(path, id);
      nodes.set(id, node);
    }
    node.known++;
    return { id, node };
  }

  function forget(id: bigint, times: bigint): void {
    const node = nodes.get(id);
    if (!node || id === ROOT) return;
    node.known -= times;
    if (node.known > 0n) return;
    nodes.delete(id);
    numbers.delete(node.number);
    if (ids.get(node.path) === id) ids.delete(node.path);
  }

  /** The known ones at `path` and in it, with their ids. */
  function knownIn(path: string): (readonly [string, bigint, Node])[] {
    const id = ids.get(path);
    const node = id === undefined ? undefined : nodes.get(id);
    if (id === undefined || !node) return [];
    if (!node.isFolder) return [[path, id, node]];
    return [...ids].flatMap(([each, inner]) => {
      const known = nodes.get(inner);
      return known && isWithin(each, path) ? [[each, inner, known] as const] : [];
    });
  }

  /** What was at `path`, and in it, is no more. */
  function lose(path: string): void {
    for (const [each, , node] of knownIn(path)) {
      ids.delete(each);
      node.isGone = true;
    }
  }

  function moved(from: string, to: string): void {
    lose(to);
    for (const [each, id, node] of knownIn(from)) {
      ids.delete(each);
      node.path = to + each.slice(from.length);
      ids.set(node.path, id);
    }
  }

  // ── What it says of them ───────────────────────────────────────────────

  let listed = new Map<string, { readonly facts: FileFacts; readonly until: number }>();
  /** Something changed: what was listed may be wrong. */
  const changed = () => {
    if (listed.size) listed = new Map();
  };

  async function factsAt(path: string, stopped: AbortSignal | null): Promise<FileFacts> {
    const known = listed.get(path);
    if (known && Date.now() < known.until) return known.facts;
    // Closing it may be what sets its time and length.
    await closed(path);
    const facts = await ask(stopped, (signal) => volume.stat(path, signal));
    if (!facts) throw new YoreError(path, "ENOENT");
    return trusted(facts);
  }

  /** Of one the kernel knows, which may be open and deleted. */
  async function factsOf(node: Node, stopped: AbortSignal | null): Promise<FileFacts> {
    if (!node.isGone) {
      const facts = await factsAt(node.path, stopped);
      return node.length === null ? facts : { ...facts, size: node.length };
    }
    const [handle] = node.open;
    if (!handle) throw new YoreError(node.path, "ENOENT");
    return { kind: "file", size: node.length ?? handle.file.size, modifiedAt: Date.now() };
  }

  function putFacts(view: DataView, at: number, node: Node, facts: FileFacts): void {
    const size = BigInt(facts.kind === "file" ? (facts.size ?? 0) : 0);
    const seconds = Math.floor(facts.modifiedAt / 1000);
    const mode = {
      folder: 0o040000 | (facts.readOnly ? 0o555 : 0o755),
      file: 0o100000 | (facts.readOnly ? 0o444 : 0o644),
      link: 0o120777,
    }[facts.kind];
    view.setBigUint64(at, node.number, true);
    view.setBigUint64(at + 8, size, true);
    view.setBigUint64(at + 16, (size + 511n) / 512n, true);
    for (const time of [24, 32, 40]) view.setBigUint64(at + time, BigInt(seconds), true);
    const rest = Math.floor((facts.modifiedAt - seconds * 1000) * 1e6);
    for (const time of [48, 52, 56]) view.setUint32(at + time, rest, true);
    view.setUint32(at + 60, mode, true);
    view.setUint32(at + 64, facts.kind === "folder" ? 2 : 1, true);
    view.setUint32(at + 68, options.uid, true);
    view.setUint32(at + 72, options.gid, true);
    view.setUint32(at + 80, 4096, true);
  }

  function attributes(node: Node, facts: FileFacts): Uint8Array {
    const body = new Uint8Array(104);
    const view = new DataView(body.buffer);
    view.setBigUint64(0, TRUST, true);
    putFacts(view, 16, node, facts);
    return body;
  }

  function found(path: string, facts: FileFacts, room = 0): { body: Uint8Array; node: Node } {
    const { id, node } = remember(path);
    node.isFolder = facts.kind === "folder";
    const body = new Uint8Array(128 + room);
    const view = new DataView(body.buffer);
    view.setBigUint64(0, id, true);
    view.setBigUint64(16, TRUST, true);
    view.setBigUint64(24, TRUST, true);
    putFacts(
      view,
      40,
      node,
      node.length === null || facts.kind !== "file" ? facts : { ...facts, size: node.length },
    );
    return { body, node };
  }

  // ── Open files ─────────────────────────────────────────────────────────

  function opened(handle: bigint, flags: number): Uint8Array {
    const body = new Uint8Array(16);
    const view = new DataView(body.buffer);
    view.setBigUint64(0, handle, true);
    view.setUint32(8, flags, true);
    return body;
  }

  /** One that is opened after all, when nobody waits for it any more. */
  const letGo = (file: OpenedFile) => {
    ask(null, (signal) => file.close(signal), { always: true }).catch(() => {});
  };
  const open = (path: string, ways: OpenWays, stopped: AbortSignal | null) =>
    ask(stopped, (signal) => volume.open(path, ways, signal), { late: letGo });

  function hold(file: OpenedFile, node: Node, writes: boolean): Uint8Array {
    const handle: Handle = { file, node, writes, failed: null };
    const id = nextHandle++;
    handles.set(id, handle);
    node.open.add(handle);
    if (writes) node.length ??= file.size ?? 0;
    // A file of unknown length is read past what `stat` says of it.
    const DIRECT_IO = 1;
    return opened(id, file.size === null && !writes ? DIRECT_IO : 0);
  }

  function handleOf(id: bigint): Handle {
    const handle = handles.get(id);
    if (!handle) throw new YoreError("not open", "ESTALE");
    return handle;
  }

  /** Closes it; what is done to its name next waits until it is. */
  function release(id: bigint): void {
    const handle = handles.get(id);
    if (!handle) return;
    handles.delete(id);
    const { node, file } = handle;
    node.open.delete(handle);
    const { path } = node;
    const done: Promise<void> = ask(null, (signal) => file.close(signal), {
      always: true,
      within: limits.change,
    })
      .catch((error: unknown) => {
        // (What was written was answered at the write, or by `settle`.)
        console.warn("[fuse] closing a file:", error instanceof Error ? error.message : error);
      })
      .finally(() => {
        const all = closing.get(path);
        all?.delete(done);
        if (all && !all.size) closing.delete(path);
        if (![...node.open].some((each) => each.writes)) node.length = null;
      });
    const all = closing.get(path);
    if (all) all.add(done);
    else closing.set(path, new Set([done]));
  }

  async function closed(path: string): Promise<void> {
    const all = closing.get(path);
    if (all) await Promise.all(all);
  }

  /** All of a stretch that is there: what is missing of an answer would be
   *  zeros to the kernel. */
  async function read(
    file: OpenedFile,
    at: number,
    count: number,
    stopped: AbortSignal,
  ): Promise<Uint8Array> {
    let out: Uint8Array | null = null;
    let have = 0;
    while (have < count) {
      const from = have;
      const some = (
        await ask(stopped, (signal) => file.read(at + from, count - from, signal))
      ).subarray(0, count - from);
      if (!some.length) break;
      if (!have && some.length === count) return some;
      out ??= new Uint8Array(count);
      out.set(some, have);
      have += some.length;
    }
    return out ? out.subarray(0, have) : EMPTY;
  }

  /** Works with the file through whoever has it open to write, or opens it. */
  async function toWrite<T>(
    node: Node,
    handle: Handle | undefined,
    stopped: AbortSignal,
    work: (file: OpenedFile) => Promise<T>,
  ): Promise<T> {
    const writer = handle?.writes ? handle : [...node.open].find((each) => each.writes);
    if (writer) return work(writer.file);
    if (node.isGone) throw new YoreError(node.path, "ENOENT");
    const file = await open(node.path, { read: false, write: true }, stopped);
    try {
      const done = await work(file);
      // Nobody else hears whether it is kept.
      if (file.settle)
        await ask(stopped, (signal) => settled(file, false, signal), { within: limits.change });
      return done;
    } finally {
      await ask(null, (signal) => file.close(signal), { always: true }).catch(() => {});
    }
  }

  async function resize(
    node: Node,
    handle: Handle | undefined,
    length: number,
    stopped: AbortSignal,
  ): Promise<void> {
    if (!Number.isSafeInteger(length)) throw new YoreError(node.path, "EFBIG");
    await toWrite(node, handle, stopped, (file) =>
      ask(stopped, (signal) => file.resize(length, signal), { within: limits.change }),
    );
    if (node.length !== null) node.length = length;
  }

  async function setModified(
    node: Node,
    handle: Handle | undefined,
    at: number,
    stopped: AbortSignal,
  ): Promise<void> {
    // By the open file where that is possible: closing it would set another.
    const writer = handle?.writes ? handle : [...node.open].find((each) => each.writes);
    const file = writer?.file;
    if (file?.setModified) await ask(stopped, async (signal) => file.setModified?.(at, signal));
    else if (volume.setModified && !node.isGone)
      await ask(stopped, async (signal) => volume.setModified?.(node.path, at, signal));
  }

  /** Whether `from` and `there`, which is at `to`, are two items for certain.
   *  `before`: what `from` was before `there` was asked for. */
  async function areTwo(
    [from, before]: readonly [string, FileFacts],
    [to, there]: readonly [string, FileFacts],
    stopped: AbortSignal,
  ): Promise<boolean> {
    // What differs is not one, unless it was changed between the two answers.
    // (An ETag says nothing here: some servers make it from the name.)
    if (!looksLike(before, there)) {
      const after = await ask(stopped, (signal) => volume.stat(from, signal));
      if (after && looksLike(before, after)) return true;
    }
    // Not what was listed for the kernel: that may show a name that is gone.
    return areTwoEntries(from, to, async (folder) => {
      const items = await ask(stopped, (signal) => volume.list(folder, signal), {
        within: limits.list,
      });
      return items.map(({ name }) => name);
    });
  }

  async function rename(from: string, to: string, replace: boolean, stopped: AbortSignal) {
    await Promise.all([closed(from), closed(to)]);
    // Under two spellings of one name the server could delete the item itself:
    // it is not asked for that, whoever wants it.
    const before = replace ? await ask(stopped, (signal) => volume.stat(from, signal)) : null;
    if (replace && !before) throw new YoreError(from, "ENOENT");
    const there = await ask(stopped, (signal) => volume.stat(to, signal));
    if (there && !(before && (await areTwo([from, before], [to, there], stopped))))
      throw new YoreError(to, "EEXIST");
    try {
      // (It may take several requests, each with a limit of its own.)
      await ask(stopped, (signal) => volume.rename(from, to, replace, signal), {
        within: limits.change,
      });
    } finally {
      changed();
    }
    if (from !== to) moved(from, to);
  }

  /** The answer to a request, or null for one that has none. */
  async function answer(
    opcode: number,
    id: bigint,
    body: Uint8Array,
    view: DataView,
    stopped: AbortSignal,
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
        // Reads side by side, writes longer than a page, files read anew when
        // they changed, and several looked up in one folder at once.
        const [ASYNC_READ, BIG_WRITES, AUTO_INVAL_DATA, PARALLEL_DIROPS] = [
          1 << 0,
          1 << 5,
          1 << 12,
          1 << 18,
        ];
        reply.setUint32(
          12,
          view.getUint32(12, true) & (ASYNC_READ | BIG_WRITES | AUTO_INVAL_DATA | PARALLEL_DIROPS),
          true,
        );
        reply.setUint16(16, 16, true);
        reply.setUint16(18, 12, true);
        reply.setUint32(20, MOST_WRITTEN, true);
        reply.setUint32(24, 1, true);
        return out;
      }
      case OP.LOOKUP: {
        const path = childOf(placeOf(id), cString(body));
        return found(path, await factsAt(path, stopped)).body;
      }
      case OP.FORGET:
        forget(id, view.getBigUint64(0, true));
        return null;
      case OP.BATCH_FORGET: {
        const count = view.getUint32(0, true);
        for (let i = 0; i < count; i++)
          forget(view.getBigUint64(8 + i * 16, true), view.getBigUint64(16 + i * 16, true));
        return null;
      }
      case OP.GETATTR: {
        const node = nodeOf(id);
        return attributes(node, await factsOf(node, stopped));
      }
      case OP.SETATTR: {
        const node = nodeOf(id);
        const [UID, GID, SIZE, MTIME, FH, NOW] = [2, 4, 8, 32, 64, 256];
        const asked = view.getUint32(0, true);
        // Whose it is there is not for us to say. Neither is who may do what
        // with it, but a program that copies permissions (cp -p, git) is not
        // failed over that, as on a memory stick.
        if (
          (asked & UID && view.getUint32(76, true) !== options.uid) ||
          (asked & GID && view.getUint32(80, true) !== options.gid)
        )
          throw new YoreError(node.path, "EPERM");
        const handle = asked & FH ? handles.get(view.getBigUint64(8, true)) : undefined;
        changed();
        if (asked & SIZE) await resize(node, handle, Number(view.getBigUint64(16, true)), stopped);
        if (asked & MTIME) {
          const at =
            asked & NOW
              ? Date.now()
              : Number(view.getBigInt64(40, true)) * 1000 + view.getUint32(60, true) / 1e6;
          await setModified(node, handle, at, stopped);
        }
        return attributes(node, await factsOf(node, stopped));
      }
      case OP.READLINK: {
        const path = placeOf(id);
        if (!volume.readLink) throw new YoreError(path, "EINVAL");
        const target = await ask(
          stopped,
          async (signal) => (await volume.readLink?.(path, signal)) ?? "",
        );
        const way = linkInside(path, target);
        if (way === null) throw new YoreError(path, "EACCES");
        return utf8.encode(way);
      }
      case OP.OPEN: {
        const path = placeOf(id);
        const access = view.getUint32(0, true) & O_ACCMODE;
        const writes = access !== 0;
        await closed(path);
        const file = await open(path, { read: access !== 1, write: writes }, stopped);
        return hold(file, nodeOf(id), writes);
      }
      case OP.CREATE: {
        const path = childOf(placeOf(id), cString(body.subarray(16)));
        const flags = view.getUint32(0, true);
        const [EXCL, WRITE_ONLY] = [0o200, 1];
        await closed(path);
        const file = await open(
          path,
          {
            read: (flags & O_ACCMODE) !== WRITE_ONLY,
            write: true,
            create: flags & EXCL ? "new" : "any",
          },
          stopped,
        );
        changed();
        const { body: out, node } = found(
          path,
          { kind: "file", size: file.size ?? 0, modifiedAt: Date.now() },
          16,
        );
        out.set(hold(file, node, true), 128);
        return out;
      }
      case OP.READ: {
        const { file } = handleOf(view.getBigUint64(0, true));
        const at = Number(view.getBigUint64(8, true));
        return read(file, at, view.getUint32(16, true), stopped);
      }
      case OP.WRITE: {
        const handle = handleOf(view.getBigUint64(0, true));
        const at = Number(view.getBigUint64(8, true));
        const count = view.getUint32(16, true);
        const { file, node } = handle;
        try {
          await ask(stopped, (signal) => file.write(at, body.subarray(40, 40 + count), signal), {
            within: limits.change,
          });
        } catch (error) {
          handle.failed ??= error instanceof Error ? error : new Error(String(error));
          throw error;
        }
        changed();
        node.length = Math.max(node.length ?? 0, at + count);
        const out = new Uint8Array(8);
        new DataView(out.buffer).setUint32(0, count, true);
        return out;
      }
      // At each close of it, and when a program wants to be sure.
      case OP.FLUSH:
      case OP.FSYNC: {
        const handle = handleOf(view.getBigUint64(0, true));
        const { file, failed } = handle;
        if (!handle.writes) return EMPTY;
        // For one that did not look at what its writes said.
        handle.failed = null;
        if (failed) throw failed;
        if (file.settle)
          await ask(stopped, (signal) => settled(file, opcode === OP.FSYNC, signal), {
            within: limits.change,
          });
        return EMPTY;
      }
      case OP.RELEASE:
        release(view.getBigUint64(0, true));
        return EMPTY;
      case OP.MKDIR: {
        const path = childOf(placeOf(id), cString(body.subarray(8)));
        await ask(stopped, (signal) => volume.makeFolder(path, signal));
        changed();
        return found(path, { kind: "folder", size: 0, modifiedAt: Date.now() }).body;
      }
      case OP.UNLINK:
      case OP.RMDIR: {
        const path = childOf(placeOf(id), cString(body));
        await closed(path);
        try {
          await ask(stopped, (signal) =>
            opcode === OP.UNLINK ? volume.remove(path, signal) : volume.removeFolder(path, signal),
          );
        } finally {
          changed();
        }
        lose(path);
        return EMPTY;
      }
      case OP.RENAME:
      case OP.RENAME2: {
        const [head, NOREPLACE] = [opcode === OP.RENAME ? 8 : 16, 1];
        const flags = opcode === OP.RENAME ? 0 : view.getUint32(8, true);
        if (flags & ~NOREPLACE) throw new YoreError("rename", "EINVAL");
        const names = body.subarray(head);
        const from = cString(names);
        const to = cString(names.subarray(utf8.encode(from).length + 1));
        await rename(
          childOf(placeOf(id), from),
          childOf(placeOf(view.getBigUint64(0, true)), to),
          !flags,
          stopped,
        );
        return EMPTY;
      }
      // As on a memory stick: programs that would like one do without.
      case OP.SYMLINK:
      case OP.MKNOD:
      case OP.LINK:
        throw new YoreError("no links and devices here", "EPERM");
      case OP.FSYNCDIR:
      case OP.ACCESS:
      case OP.DESTROY:
        return EMPTY;
      case OP.STATFS: {
        const out = new Uint8Array(80);
        const reply = new DataView(out.buffer);
        const BLOCK = 4096;
        const space = volume.space ? await ask(stopped, async (s) => volume.space?.(s)) : undefined;
        const blocks = (bytes = 0) => BigInt(Math.max(0, Math.floor(bytes / BLOCK)) || 0);
        reply.setBigUint64(0, blocks(space?.total), true);
        reply.setBigUint64(8, blocks(space?.free), true);
        reply.setBigUint64(16, blocks(space?.free), true);
        reply.setUint32(40, BLOCK, true);
        reply.setUint32(44, 255, true);
        reply.setUint32(48, BLOCK, true);
        return out;
      }
      case OP.OPENDIR: {
        const path = placeOf(id);
        const items = await ask(stopped, (signal) => volume.list(path, signal), {
          within: limits.list,
        });
        const until = Date.now() + LISTED_MS;
        const seen = new Set<string>();
        const out = [
          { name: ".", number: nodeOf(id).number, kind: "folder" as FileFacts["kind"] },
          { name: "..", number: 1n, kind: "folder" as FileFacts["kind"] },
        ];
        for (const item of items) {
          const { name } = item;
          if (!isName(name) || seen.has(name)) continue;
          seen.add(name);
          const at = childOf(path, name);
          const facts = trusted(item);
          // (One that is written or closed now is asked for.)
          if (!closing.has(at)) listed.set(at, { facts, until });
          out.push({ name, number: nodeAt(at)?.number ?? hashOf(at), kind: facts.kind });
        }
        setTimeout(() => {
          for (const [at, each] of listed) if (each.until <= Date.now()) listed.delete(at);
        }, LISTED_MS + 1).unref();
        const handle = nextHandle++;
        folders.set(handle, out);
        return opened(handle, 0);
      }
      case OP.READDIR: {
        const items = folders.get(view.getBigUint64(0, true)) ?? [];
        const room = view.getUint32(16, true);
        const out = new Uint8Array(room);
        const reply = new DataView(out.buffer);
        const TYPE = { folder: 4, file: 8, link: 10 };
        let used = 0;
        for (let i = Number(view.getBigUint64(8, true)); i < items.length; i++) {
          const item = items[i];
          if (!item) break;
          const name = utf8.encode(item.name);
          const length = (24 + name.length + 7) & ~7;
          if (used + length > room) break;
          reply.setBigUint64(used, item.number, true);
          reply.setBigUint64(used + 8, BigInt(i + 1), true);
          reply.setUint32(used + 16, name.length, true);
          reply.setUint32(used + 20, TYPE[item.kind], true);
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

  /** The requests that wait for the other side, to be stopped. */
  const waiting = new Map<bigint, AbortController>();

  return {
    async finish(within) {
      for (const id of Array.from(handles.keys())) release(id);
      await Promise.race([
        Promise.all([...closing.values()].flatMap((all) => [...all])),
        new Promise((done) => {
          setTimeout(done, within);
        }),
      ]);
    },
    async serve(request) {
      const head = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const body = request.subarray(IN_HEADER, head.getUint32(0, true));
      const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const opcode = head.getUint32(4, true);
      const unique = head.getBigUint64(8, true);
      if (opcode === OP.INTERRUPT) {
        const stopped = waiting.get(view.getBigUint64(0, true));
        if (stopped)
          setTimeout(() => {
            stopped.abort();
          }, limits.stopped);
        return;
      }
      const stopped = new AbortController();
      waiting.set(unique, stopped);
      let out: Uint8Array | null;
      let errno = 0;
      try {
        out = await answer(opcode, head.getBigUint64(16, true), body, view, stopped.signal);
      } catch (error) {
        errno = errnoOf(error);
        out = EMPTY;
      } finally {
        waiting.delete(unique);
      }
      if (out) options.reply(answerBytes(unique, errno, out));
    },
  };
}
