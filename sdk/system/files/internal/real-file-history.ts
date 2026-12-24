// The history of real files: which versions are kept, and when. The policy is
// the one Yore's own disk has (version-ledger.ts over versions-policy.ts);
// what differs is what a real file is.
//
// A save replaces the file and is done: it never waits for its history, and
// is a save without one when the store is full, broken or slow. So the old
// file is held open before the save, and everything else happens after it, one
// thing after another in this program. (Of a large file a clone is made before
// the save, which takes no space; where a file cannot be cloned it gets no
// version, and the user is told once.) First the save is accounted for in one
// short transaction, which says whether the replaced content is a version;
// only then is that content read (from the held file, which the replacement
// left as it was), cut into chunks, and written a little at a time.
//
// Another program may change a file at any time. Each file's modified time
// and size as last accounted for are in the store, so a change nobody
// accounted for is seen at the next look: when this program hears of it, and
// before anything else is recorded. It is a session of its own ("outside"),
// and what the file holds after it is kept. Several Yore programs share the
// store, so one's save is not an outside change to another.
//
// Versions are a file's: of its inode, born when it was. Its path is only
// where to look for it. A new file that has the name of one that is gone
// starts with none, unless it took that one's place in a save (`adopt`). The
// others stay with the file that is gone, to be restored, cleared, or taken
// over by the new one when the user says so.

import { YoreError } from "../../../std/errors.ts";
import type { RealFileClones } from "../../../platform/real-file-clones.ts";
import type { RealStat } from "../../../platform/real-files.ts";
import { asideKey, isOwnWrite } from "./answered-save.ts";
import { encodeStreams, disposeChunkWorker } from "./chunk-client.ts";
import { decodeChunk, encodeStream, sha256Hex, type EncodedChunk } from "./chunk-codec.ts";
import { fastcdcCuts } from "./fastcdc.ts";
import type {
  HistoryFile,
  SessionInfo,
  SessionParticipant,
  VersionListRow,
  WriteCtx,
} from "./file-records.ts";
import { usageOf } from "./history-usage.ts";
import { isNamedKey, isPrivateKey, isSecret, keepsSecrets, KEY_LINE } from "./kept-paths.ts";
import { mimeForName } from "./mime.ts";
import {
  backupsOf,
  type ClonedContent,
  type FileAt,
  type FileContent,
  type FileMoment,
  type FileSave,
  type FolderLists,
  type RealFileHistory,
  type RealFileVersions,
  type VersionedFiles,
  type Whereabouts,
} from "./real-file-versions.ts";
import {
  addParticipants,
  beginSession,
  captureLive,
  clearVersions,
  dropAside,
  endSession,
  keepAside,
  labelVersion,
  pruneRecord,
  recordWrite,
  resolveWriteSession,
  type LedgerRecord,
  type LedgerVersion,
} from "./version-ledger.ts";
import type { RealFileVersionStore, VersionedFile, VersionTransaction } from "./version-store.ts";
import { lettingGoOrder, VERSIONS_CAP } from "./versions-cap.ts";
import { othersWroteSince, sessionsToSweep, type SessionRow } from "./versions-policy.ts";

/** Whose session a change another program made is (app-face.ts names it). */
export const OUTSIDE_APP = "outside";

/** Of a larger file (a disc, a machine's disk) the versions are clones, or
 *  there are none. */
const LARGEST = 64 * 1024 * 1024;
/** Up to this size a file is cut into chunks here, and from it on in the
 *  chunk worker. */
const INLINE_ENCODE = 512 * 1024;
/** Up to this size a save is compared with what it replaced. */
const COMPARE_MOST = 4 * 1024 * 1024;
/** How long the chunk worker is kept with nothing to do. */
const WORKER_IDLE_MS = 30_000;
/** The most of a version written in one transaction. */
const BATCH_BYTES = 1024 * 1024;
/** The chunks of a version read in one transaction. */
const BATCH_CHUNKS = 64;
/** The store's size is looked at after this many bytes were written to it. */
const CAP_CHECK_BYTES = 8 * 1024 * 1024;
/** A change of another program is looked at once it has been this quiet, … */
const OUTSIDE_QUIET_MS = 2000;
/** … and of one file no more often than this. */
const OUTSIDE_EVERY_MS = 60_000;
/** A list of versions waits this long for what is still being recorded. */
const LIST_WAIT_MS = 1000;
const SWEEP_AFTER_MS = 5000;
/** A clone that no version names is one that is being made or, after this long,
 *  one that was left behind. */
const CLONE_LEFT_MS = 60 * 60 * 1000;
/** The files a sweep asks after. */
const SWEEP_FILES = 50;
/** How long a sweep looks, in all, into files that may be ones that are gone. */
const LOOK_MS = 3000;
/** What is compared of a file before all of it is read. */
const LOOK_START = 4096;
/** How long the versions without a name of a deleted file stay, from when it
 *  was found to be gone. */
const GONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** … and on how many days after that Yore ran: a clock may jump. */
const GONE_KEPT_DAYS = 3;
/** No new version is kept with less than this part of the volume free, … */
const LEAST_FREE_PART = 0.05;
/** … which on a large one is no more than this, and on a small one no less. */
const LEAST_FREE_MOST = 10 * 1024 ** 3;
const LEAST_FREE = 1024 ** 3;
/** Versions are made again only with this much more, so that a disk at the
 *  limit is not full again with the next file. */
const FREE_AGAIN = 1.25;

/** The space that must be free on a volume of `total` bytes. */
export const leastFree = (total: number): number =>
  Math.max(LEAST_FREE, Math.min(total * LEAST_FREE_PART, LEAST_FREE_MOST));

/** The saves whose history waits at most: one that never comes to its turn
 *  holds a file open. */
const WAITING_MOST = 64;
/** How long the end of the program waits for the last versions. */
const DISPOSE_WAIT_MS = 10_000;

export interface RealFileHistoryOptions {
  readonly store: RealFileVersionStore;
  /** What clones large files, where the host can. */
  readonly clones?: RealFileClones;
  /** Whose a save is that names no window and no app. */
  readonly source?: string;
  /** Who a session is recorded with. */
  readonly participants?: () => SessionParticipant[];
  /** The most the versions without a name take, of all files. */
  readonly cap?: number;
  /** Whether a volume is one to keep nothing of: another than the home's that
   *  is encrypted or can be taken away. */
  readonly foreign?: (path: string) => boolean;
  /** Tells the user something, once. */
  readonly tell?: (message: string) => void;
  /** Of the look after all files, which a test does not wait seconds for:
   *  when it begins, how long it reads, and that it is done. */
  readonly sweep?: {
    readonly afterMs?: number;
    readonly lookMs?: number;
    readonly done?: () => void;
  };
}

/** What a sweep has seen of the folders files are gone from: each file in them
 *  is read once, for all that are gone. */
interface LastLook {
  /** When it has taken long enough (`performance.now`). */
  readonly until: number;
  readonly lists: Map<string, Awaited<ReturnType<VersionedFiles["ops"]["list"]>>>;
  readonly starts: Map<string, Uint8Array>;
  readonly hashes: Map<string, readonly string[]>;
}

const LOW_SPACE = "No new versions are kept while the disk is almost full.";
const LOW_NOTE = "low";
/** The versions in the store were looked at for keys (`letKeysGo`). */
const KEYS_NOTE = "keys";
/** The home's volume, in the store. */
const HOME_VOLUME = 0;

const signatureOf = (stat: RealStat) => `${String(stat.modifiedAt)}:${String(stat.size)}`;

const isLarge = (stat: RealStat) => stat.size >= LARGEST;

const NONE_KEPT = "No versions are kept of this file.";
const TOO_LARGE = "This file is too large to keep versions of.";

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const join = (folder: string, name: string) => `${folder === "/" ? "" : folder}/${name}`;

const isLongGone = ({ goneAt, goneDays }: VersionedFile, now: number) =>
  goneAt !== null && goneAt <= now - GONE_KEPT_MS && goneDays >= GONE_KEPT_DAYS;

function newestOf(tx: VersionTransaction, id: string): LedgerVersion | null {
  return tx
    .listVersions(id)
    .reduce<LedgerVersion | null>(
      (last, one) => (last && (last.ts - one.ts || last.vid - one.vid) > 0 ? last : one),
      null,
    );
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listRow(version: LedgerVersion): VersionListRow {
  return {
    vid: version.vid,
    ts: version.ts,
    size: version.size,
    type: version.snapshot.type,
    session: version.session ?? null,
    reason: version.reason ?? "legacy",
    label: version.label ?? null,
  };
}

function sessionInfo(row: SessionRow): SessionInfo {
  const { tab: _program, ...info } = row;
  return { ...info, participants: row.participants.map((person) => ({ ...person })) };
}

/** What the ledger reads of a file at one moment. Its `blob` only has a size:
 *  the bytes are read once a version is made of them. */
function recordOf(
  file: Pick<FileMoment, "id" | "path" | "stat">,
  versioning: boolean,
): LedgerRecord {
  const name = nameOf(file.path);
  const { size, modifiedAt } = file.stat;
  return {
    id: file.id,
    type: "file",
    name,
    mime: mimeForName(name),
    size,
    modifiedAt,
    blob: { size },
    ...(versioning ? {} : { versioning: false }),
  };
}

/** The ids of the chunks that `bytes` are kept as; null when `isLate` says so. */
async function chunksOf(bytes: Uint8Array): Promise<string[]>;
async function chunksOf(bytes: Uint8Array, isLate: () => boolean): Promise<string[] | null>;
async function chunksOf(bytes: Uint8Array, isLate = () => false): Promise<string[] | null> {
  const ids: string[] = [];
  let at = 0;
  for (const length of fastcdcCuts(bytes)) {
    if (isLate()) return null;
    ids.push(await sha256Hex(bytes.subarray(at, at + length)));
    at += length;
  }
  return ids;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return a.length === b.length;
}

/** The content of the file at `path`, as `stat` says it is now. */
async function contentAt(
  { ops }: VersionedFiles,
  path: string,
  stat: RealStat,
): Promise<FileContent | null> {
  const held = (await ops.hold?.(path).catch(() => null)) ?? null;
  const same = () => {
    const now = held?.stat();
    return now?.inode === stat.inode && signatureOf(now) === signatureOf(stat) ? now : null;
  };
  // (A file with several names is written over in place.)
  if (held && same()?.links === 1)
    return {
      async read() {
        const bytes = await held.read(0, stat.size);
        return bytes.length === stat.size && same() ? bytes : null;
      },
      close: () => {
        held.close();
      },
    };
  held?.close();
  const bytes = await ops.read(path, stat).catch(() => null);
  return bytes && { read: () => Promise.resolve(bytes), close() {} };
}

export function createRealFileVersions(options: RealFileHistoryOptions): RealFileVersions {
  const { store, clones, cap = VERSIONS_CAP } = options;
  let files: VersionedFiles | null = null;
  let tail: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | null = null;
  /** Why the last version could not be kept, until one can be again. */
  let failed: string | null = null;
  let unchecked = CAP_CHECK_BYTES;
  /** What versions brought from elsewhere may still take (looked at again once
   *  it is used up). */
  let roomToBring = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  /** The device number of the home's volume, now: many file systems have
   *  another after each start of the computer. */
  let homeDevice = NaN;
  /** Whether the last look found too little space. */
  let low: boolean | null = null;
  let waiting = 0;
  let sweeping: ReturnType<typeof setTimeout> | null = null;
  /** The clones that are versions now, and stay when what brought them is
   *  closed. */
  const taken = new Set<string>();
  /** Files whose earlier ids at their path were looked for. */
  const adopted = new Set<string>();
  /** Files another program changed, to be looked at. */
  const due = new Map<
    string,
    { readonly timer: ReturnType<typeof setTimeout>; look(): Promise<void> }
  >();
  /** When a change of another program was last kept, by path. */
  const looked = new Map<string, number>();

  function filesOf(): VersionedFiles {
    if (!files) throw new Error("The history is of no filesystem yet");
    return files;
  }

  /** Runs `job` after every earlier one. Its failure is noted, and stops
   *  nothing else. */
  function enqueue(job: () => Promise<void>): void {
    tail = tail.then(job).catch((error: unknown) => {
      if (failed === null) console.warn("[file-history] no version was kept:", error);
      failed = message(error);
    });
  }

  /** The same, for whoever waits: `answer` settles it, at the latest when the
   *  job ends. */
  function asked<T>(job: (answer: (value: T) => void) => Promise<T>): Promise<T> {
    if (disposal) return Promise.reject(new Error("The history is closed"));
    return new Promise<T>((resolve, reject) => {
      enqueue(async () => {
        try {
          resolve(await job(resolve));
        } catch (error) {
          // A refusal says itself what it is, and nothing is broken.
          if (error instanceof YoreError) {
            reject(error);
            return;
          }
          reject(new YoreError(`The file's versions: ${message(error)}`, "EIO"));
          throw error;
        }
      });
    });
  }

  /** Whether the program ends. (Asked anew after each wait.) */
  const stopped = () => disposal !== null;

  /** One step of a sweep, in its turn. A sweep itself is not in the queue:
   *  nobody waits for more than a step of it, and none is begun once the
   *  program ends. */
  function step<T>(job: () => Promise<T>): Promise<T> {
    if (disposal) return Promise.reject(new Error("The history is closed"));
    return new Promise<T>((resolve, reject) => {
      enqueue(() => job().then(resolve, reject));
    });
  }

  // ── Content ──────────────────────────────────────────────────────────
  async function encode(bytes: Uint8Array): Promise<EncodedChunk[]> {
    if (bytes.length <= INLINE_ENCODE) return encodeStream(bytes);
    if (idle) clearTimeout(idle);
    idle = null;
    const [chunks] = await encodeStreams([bytes.slice().buffer]);
    idle = setTimeout(() => {
      idle = null;
      enqueue(() => disposeChunkWorker());
    }, WORKER_IDLE_MS);
    return chunks ?? [];
  }

  /** Whether there is too little space for a new version. Told once, by the
   *  first program that finds it so. */
  async function isLow(): Promise<boolean> {
    const space = await filesOf()
      .space()
      .catch(() => null);
    const was = low ?? (await store.run((tx) => tx.noted(LOW_NOTE)));
    const now = space ? space.free < leastFree(space.total) * (was ? FREE_AGAIN : 1) : was;
    if (now !== low) {
      low = now;
      if (await store.run((tx) => tx.note(LOW_NOTE, now))) if (now) options.tell?.(LOW_SPACE);
    }
    return now;
  }

  /** Writes a new version's content; false when it could not be read. */
  async function write(id: string, vid: number, chunks: EncodedChunk[] | null): Promise<boolean> {
    if (!chunks) {
      await store.run((tx) => tx.deleteVersion(vid));
      return false;
    }
    for (let at = 0; ; ) {
      const batch: EncodedChunk[] = [];
      let bytes = 0;
      while (at + batch.length < chunks.length && bytes < BATCH_BYTES) {
        const chunk = chunks[at + batch.length];
        if (!chunk) break;
        batch.push(chunk);
        bytes += chunk.data.byteLength;
      }
      const start = at;
      at += batch.length;
      const last = at >= chunks.length;
      const there = await store.run(async (tx) => {
        const kept = tx.putContent(vid, start, batch, last);
        if (kept && last) await pruneRecord(tx, id, Date.now());
        return kept;
      });
      unchecked += bytes;
      if (!there) return false;
      if (last) break;
    }
    return unchecked < CAP_CHECK_BYTES || makeRoom(vid);
  }

  /** Lets versions without a name go until those fit; false when `made`, the
   *  last one, had to go too. */
  async function makeRoom(made?: number): Promise<boolean> {
    for (let fits = true; ; ) {
      /** The files a clone went of. */
      const less = await store.run((tx) => {
        const files = new Set<string>();
        let bytes = tx.storedBytes();
        if (bytes > cap) bytes = tx.unnamedBytes();
        if (bytes > cap) {
          const rows = new Map(tx.capRows().map((row) => [row.vid, row]));
          for (const vid of lettingGoOrder([...rows.values()], cap)) {
            if (bytes <= cap) break;
            bytes -= tx.letGo(vid, Date.now());
            if (vid === made) fits = false;
            const row = rows.get(vid);
            if (row?.held) files.add(row.recordId);
          }
        }
        unchecked = 0;
        return files;
      });
      if (!less.size) return fits;
      // What a clone shared with others of its file is theirs now.
      for (const id of less) await weigh(id);
    }
  }

  // ── Clones ───────────────────────────────────────────────────────────
  function dropClone(name: string): void {
    enqueue(async () => {
      await clones?.remove(name).catch((error: unknown) => {
        console.warn("[file-history]", name, error);
      });
    });
  }

  /** A clone of the large file at `path`, which `stat` describes; null when it
   *  cannot be cloned, or is another by now. */
  async function cloneAt(
    path: string,
    stat: RealStat,
  ): Promise<Pick<FileMoment, "content" | "unkept">> {
    const name = (await clones?.take(path)) ?? null;
    if (name === null) return { content: null, unkept: true };
    const now = await filesOf()
      .ops.stat(path)
      .catch(() => null);
    if (
      now?.inode !== stat.inode ||
      now.device !== stat.device ||
      signatureOf(now) !== signatureOf(stat)
    ) {
      dropClone(name);
      return { content: null };
    }
    return {
      content: {
        clone: name,
        read: () => Promise.resolve(null),
        close() {
          if (!taken.delete(name)) dropClone(name);
        },
      },
    };
  }

  /** Notes what the clones of a file take: each, what no other file shares; and
   *  the newest without a name, which stays longest, also what they share with
   *  each other and the file has not any more. */
  async function weigh(id: string): Promise<void> {
    if (!clones) return;
    const versions = await store.run((tx) => tx.clones(id));
    if (!versions.length) return;
    versions.sort((a, b) => b.ts - a.ts || b.vid - a.vid);
    const last = versions.find(({ label }) => label === null) ?? versions[0];
    const own = new Map<number, number>();
    let shared = 0;
    for (const { vid, clone, size } of versions) {
      // (Where nobody says, it may be all of it.)
      const space = await clones.space(clones.pathOf(clone));
      const bytes = Math.min(size, space?.own ?? size);
      own.set(vid, bytes);
      shared = Math.max(shared, size - bytes);
    }
    const path = await filesOf().pathOf(id);
    const file = path === null ? null : await clones.space(path);
    const withFile = file ? Math.max(0, file.size - file.own) : 0;
    const rest = Math.max(0, shared - withFile);
    await store.run((tx) => {
      for (const [vid, bytes] of own) tx.setHeld(vid, bytes + (vid === last?.vid ? rest : 0));
    });
  }

  async function weighAll(all: readonly { readonly recordId: string }[]): Promise<void> {
    for (const id of new Set(all.map(({ recordId }) => recordId))) await weigh(id);
  }

  /** Makes the clone `name` the content of a new version; false when the version
   *  could not stay. */
  async function writeClone(id: string, vid: number, name: string): Promise<boolean> {
    if (!(await store.run((tx) => tx.putClone(vid, name)))) return false;
    taken.add(name);
    return fit(id, vid);
  }

  /** Weighs the clones of a file and lets go what is too much now; false when the
   *  version `made` had to go too. */
  async function fit(id: string, made?: number): Promise<boolean> {
    await weigh(id);
    if ((await store.run((tx) => pruneRecord(tx, id, Date.now()))).length) await weigh(id);
    return makeRoom(made);
  }

  /** Deletes the clones that no version has, and looks at what the others take:
   *  the files they are of have changed since. */
  async function sweepClones(): Promise<void> {
    if (!clones) return;
    const old = await clones.madeBefore(Date.now() - CLONE_LEFT_MS);
    const all = await store.run((tx) => tx.allClones());
    const known = new Set(all.map(({ clone }) => clone));
    for (const name of old)
      if (!known.has(name))
        await clones.remove(name).catch((error: unknown) => {
          console.warn("[file-history]", name, error);
        });
    if (!all.length || stopped()) return;
    await step(async () => {
      await weighAll(all);
      await makeRoom();
    });
  }

  /** Runs `operation` in one transaction, tells `counted` its answer, and
   *  writes the content of the version it made. */
  async function keep<T>(
    file: FileMoment | null,
    operation: (tx: VersionTransaction) => Promise<T>,
    { counted, chunks }: { counted?: (answer: T) => void; chunks?: EncodedChunk[] } = {},
  ): Promise<{ answer: T; kept: boolean }> {
    let vid: number | undefined;
    const answer = await store.run(async (tx) => {
      const result = await operation(tx);
      vid = tx.added.at(-1);
      return result;
    });
    counted?.(answer);
    let kept = true;
    if (file && vid !== undefined) {
      const clone = file.content?.clone;
      if (await isLow()) kept = await write(file.id, vid, null);
      else if (clone !== undefined) kept = await writeClone(file.id, vid, clone);
      else {
        let content = chunks ?? null;
        if (!content) {
          const bytes = await file.content?.read();
          content = bytes ? await encode(bytes) : null;
        }
        kept = await write(file.id, vid, content);
      }
    }
    failed = null;
    if (file) filesOf().changed(file.id);
    return { answer, kept };
  }

  /** The versions that hold a window's text while the user is asked whose
   *  stays (`asideKey`). */
  const asides = new Map<string, number>();

  async function replaceAside(
    id: string,
    context: WriteCtx | undefined,
    vid: number | null,
  ): Promise<void> {
    const key = asideKey(id, context);
    if (key === null) return;
    const before = asides.get(key);
    if (vid === null) asides.delete(key);
    else asides.set(key, vid);
    if (before === undefined) return;
    await store.run((tx) => dropAside(tx, id, before));
    filesOf().changed(id);
  }

  // ── Which file is it ─────────────────────────────────────────────────
  /** Another program that saves a file may put a new one in its place, and
   *  that has an id of its own. What was kept of the file that was there is
   *  its history when it is seen to have taken that one's place, or when that
   *  one is its backup now. Else it has none, and is offered what there is
   *  (`earlier`): a likeness of name or content does not tell them apart. */
  async function adopt({ id, path, stat }: FileAt): Promise<void> {
    if (adopted.has(id)) return;
    const others = await store.run((tx) =>
      tx.file(id)
        ? []
        : [
            ...tx.filesAt(path),
            // (Seen as it was renamed; its last version has the name it had.)
            ...backupsOf(path)
              .flatMap((backup) => tx.filesAt(backup))
              .filter((other) => newestOf(tx, other.id)?.snapshot.name === nameOf(path)),
          ],
    );
    for (const other of others) {
      if (other.device !== volumeOf(stat) || filesOf().isOpen(other.id)) continue;
      const found = await whereIs(other);
      if (found.state === "away") continue;
      if (found.state === "here") {
        if (found.path !== other.path)
          await store.run((tx) => {
            tx.setPath(other.id, found.path);
          });
        if (!backupsOf(path).includes(found.path)) continue;
      } else if (!filesOf().replaced(other.id, stat)) continue;
      await store.run((tx) => {
        tx.rename(other.id, id);
        tx.setPath(id, path);
      });
      break;
    }
    adopted.add(id);
  }

  /** The files with versions that had the name of `file` before it, and are
   *  not found any more. */
  async function earlierThan({ id, path, stat }: FileAt): Promise<VersionedFile[]> {
    const others = await store.run((tx) =>
      tx
        .filesAt(path)
        .filter(
          (other) =>
            other.id !== id && other.device === volumeOf(stat) && newestOf(tx, other.id) !== null,
        ),
    );
    const found: VersionedFile[] = [];
    for (const other of others) {
      const { state } = await whereIs(other);
      if (state === "gone" || state === "lost") found.push(other);
    }
    return found;
  }

  /** The clone `name`, of `size` bytes, as the content of a version; null when
   *  it is not there. */
  async function clonedContent(name: string, size: number): Promise<ClonedContent | null> {
    if (!clones || !(await clones.space(clones.pathOf(name)))) return null;
    const from = clones;
    return {
      blob: (type) => from.blob(name, type),
      async hold() {
        const own = await from.take(from.pathOf(name));
        if (own === null) throw new YoreError("The version can’t be read", "EIO");
        return {
          source: { path: from.pathOf(own), size },
          close: () => {
            dropClone(own);
          },
        };
      },
    };
  }

  /** A version and its content, or null when it is not there (any more). */
  async function contentOf(
    id: string,
    vid: number,
  ): Promise<{ version: LedgerVersion; content: Uint8Array | ClonedContent } | null> {
    const found = await store.run(async (tx) => {
      const version = await tx.getVersion(vid);
      return version?.recordId === id && tx.hasContent(vid)
        ? { version, clone: tx.cloneOf(vid), hashes: tx.contentOf(vid) }
        : null;
    });
    if (!found) return null;
    const { version, clone, hashes } = found;
    if (clone !== null) {
      const content = await clonedContent(clone, version.size);
      return content && { version, content };
    }
    const parts: Uint8Array[] = [];
    for (let at = 0; at < hashes.length; at += BATCH_CHUNKS) {
      const batch = hashes.slice(at, at + BATCH_CHUNKS);
      const chunks = await store.run((tx) => batch.map((hash) => tx.chunk(hash)));
      for (const chunk of chunks) {
        // It was let go meanwhile.
        if (!chunk) return null;
        parts.push(await decodeChunk(chunk.data, chunk.enc));
      }
    }
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return { version, content: bytes };
  }

  /** The volume a file is on, as the store names it. */
  const volumeOf = (stat: RealStat) => (stat.device === homeDevice ? HOME_VOLUME : stat.device);

  async function whereIs(file: VersionedFile, lists?: FolderLists): Promise<Whereabouts> {
    const at = await filesOf().find(
      file.device === HOME_VOLUME ? { ...file, device: homeDevice } : file,
      lists,
    );
    // That it was deleted only the program that held it may know (Linux): it
    // is noted, and true for the next one, which does not find it.
    let { goneAt } = file;
    if (at.state === "gone") goneAt ??= Date.now();
    else if (at.state === "here") goneAt = null;
    if (goneAt !== file.goneAt)
      await store.run((tx) => {
        tx.setGone(file.id, goneAt);
      });
    return at.state === "lost" && goneAt !== null ? { state: "gone" } : at;
  }

  async function findHome(): Promise<void> {
    const { ops } = filesOf();
    homeDevice = (await ops.stat(ops.homeDirectory()))?.device ?? NaN;
    await store.run((tx) => {
      tx.ranOn(Date.now());
    });
  }

  /** What the store keeps of a file beside its versions. */
  const fileRow = (id: string, path: string, stat: RealStat) => ({
    id,
    path,
    device: volumeOf(stat),
    signature: signatureOf(stat),
  });

  /** Accounts for a change nobody did: the file is not as the store says. */
  async function countOutside(
    tx: VersionTransaction,
    file: FileMoment,
    app = OUTSIDE_APP,
  ): Promise<boolean> {
    const known = tx.file(file.id);
    if (!known || known.signature === signatureOf(file.stat)) return false;
    const now = Math.min(file.stat.modifiedAt, Date.now());
    const session = await resolveWriteSession(tx, file.id, { source: app, now, tab: store.owner });
    // What it was before is not there any more.
    await recordWrite(tx, recordOf(file, false), recordOf(file, false), { session, now });
    return true;
  }

  /** The file as it is, for the ledger, with what others did to it counted. */
  async function liveOf(tx: VersionTransaction, file: FileMoment): Promise<LedgerRecord> {
    await countOutside(tx, file);
    tx.putFile(fileRow(file.id, file.path, file.stat));
    return recordOf(file, file.content !== null);
  }

  async function lookAt(file: FileMoment, app: string | undefined): Promise<void> {
    await adopt(file);
    const signature = signatureOf(file.stat);
    const last = await store.run(async (tx) => {
      const known = tx.file(file.id);
      if (!known || known.signature === signature) return null;
      const state = await tx.getState(file.id);
      return state?.capturedVid != null && state.capturedRev === state.rev
        ? tx.contentOf(state.capturedVid)
        : [];
    });
    if (!last) return;
    if (isLarge(file.stat)) {
      const cloned = await moment(file.id, file.path, file.stat);
      if (cloned.content) await closing(cloned, () => keepOutside(cloned, app));
      return;
    }
    const bytes = await file.content?.read();
    if (!bytes) return;
    const chunks = await encode(bytes);
    if (last.length === chunks.length && chunks.every((chunk, i) => chunk.hash === last[i])) {
      // Only its date is another.
      looked.set(file.path, Date.now());
      await store.run((tx) => {
        tx.putFile(fileRow(file.id, file.path, file.stat));
      });
      return;
    }
    await keepOutside(file, app, { chunks });
  }

  /** Keeps the file as another program left it. */
  async function keepOutside(
    file: FileMoment,
    app: string | undefined,
    content: { chunks?: EncodedChunk[] } = {},
  ): Promise<void> {
    looked.set(file.path, Date.now());
    await keep(
      file,
      async (tx) => {
        if (!(await countOutside(tx, file, app))) return;
        tx.putFile(fileRow(file.id, file.path, file.stat));
        await captureLive(tx, recordOf(file, true), "burst", Date.now());
      },
      content,
    );
  }

  function changed(path: string, app?: string): void {
    if (disposal) return;
    const now = Date.now();
    for (const [at, when] of looked) if (now - when > OUTSIDE_EVERY_MS) looked.delete(at);
    const earlier = due.get(path);
    if (earlier) clearTimeout(earlier.timer);
    const look = () => {
      due.delete(path);
      return filesOf()
        .between(path, async () => {
          const stat = await filesOf().ops.stat(path);
          if (!stat || !(await keeps(path, stat))) return;
          const id = filesOf().idAt(path, stat);
          // (A large one is cloned once it is known that it changed.)
          const file: FileMoment = isLarge(stat)
            ? { id, path, stat, content: null }
            : await moment(id, path, stat);
          enqueue(() => closing(file, () => lookAt(file, app)));
        })
        .catch((error: unknown) => {
          console.warn("[file-history]", path, error);
        });
    };
    const at = Math.max(now + OUTSIDE_QUIET_MS, (looked.get(path) ?? 0) + OUTSIDE_EVERY_MS);
    due.set(path, { timer: setTimeout(() => void look(), at - now), look });
  }

  // ── Programs that ended, files that went ─────────────────────────────
  /** The versions that are private keys, kept before those were known, go; not
   *  those with a name. (Never by the file's name: that may be a mistake, and
   *  is changed back.) Later ones are not made (`keeps`). */
  async function letKeysGo(): Promise<void> {
    const versions = await store.run((tx) =>
      tx.noted(KEYS_NOTE) ? null : tx.capRows().filter(({ label }) => !label),
    );
    if (!versions) return;
    const keys: typeof versions = [];
    for (let at = 0; at < versions.length; at += BATCH_CHUNKS) {
      const batch = versions.slice(at, at + BATCH_CHUNKS);
      const starts = await store.run((tx) =>
        batch.map((version) => {
          const [first] = tx.contentOf(version.vid);
          return { version, chunk: first === undefined ? null : tx.chunk(first) };
        }),
      );
      if (disposal) return;
      for (const { version, chunk } of starts)
        if (chunk && isPrivateKey(await decodeChunk(chunk.data, chunk.enc))) keys.push(version);
    }
    await store.run(async (tx) => {
      tx.note(KEYS_NOTE, true);
      for (const { vid, recordId } of keys) {
        // (Somebody may have named it meanwhile.)
        if ((await tx.getVersion(vid))?.label) continue;
        await tx.deleteVersion(vid);
        if (!(await tx.versionMeta(recordId)).length) tx.forget([recordId]);
      }
    });
    if (keys.length) await store.giveBack();
  }

  async function sweep(): Promise<void> {
    await letKeysGo();
    if (disposal) return;
    await sweepClones();
    if (stopped()) return;
    const now = Date.now();
    const found = await store.run(async (tx) => {
      const files = tx.files();
      // Those with versions to let go.
      const over = new Set<VersionedFile>();
      for (const file of files)
        if (isLongGone(file, now)) {
          const kept = await tx.versionMeta(file.id);
          if (!kept.length || kept.some(({ label }) => !label)) over.add(file);
        }
      return { sessions: tx.openSessions(), unfinished: tx.unfinished(), files, over };
    });
    const alive = await store.alive([
      ...found.sessions.flatMap(({ tab }) => (tab ? [tab] : [])),
      ...found.unfinished.map(({ owner }) => owner),
    ]);
    const lost = found.unfinished.filter(({ owner }) => !alive.has(owner));
    if (lost.length)
      await store.run(async (tx) => {
        for (const { vid } of lost) await tx.deleteVersion(vid);
      });
    for (const { sid, endReason, endedAt } of sessionsToSweep(found.sessions, now, alive)) {
      const row = found.sessions.find((session) => session.sid === sid);
      await step(async () => {
        const file = row && !row.implicit ? await fileNow(row.recordId) : null;
        await closing(file, () =>
          keep(file, async (tx) => {
            const live = file && (await liveOf(tx, file));
            await endSession(tx, sid, live, { now, reason: endReason, endedAt });
          }),
        );
      });
    }
    const others = found.files.filter((file) => !found.over.has(file));
    for (let i = others.length - 1; i > 0; i--) {
      const at = Math.floor(Math.random() * (i + 1));
      [others[i], others[at]] = [others[at], others[i]] as [VersionedFile, VersionedFile];
    }
    const lists: FolderLists = new Map();
    const over: VersionedFile[] = [];
    for (const file of [...found.over, ...others].slice(0, SWEEP_FILES))
      await careful(file, async () => {
        if (await step(() => askAfter(file, now, lists))) over.push(file);
      });
    const look: LastLook = {
      until: performance.now() + (options.sweep?.lookMs ?? LOOK_MS),
      lists: new Map(),
      starts: new Map(),
      hashes: new Map(),
    };
    for (const file of over) await careful(file, () => letGo(file, look));
  }

  /** Does something about a file that may be gone. If that fails, it may not. */
  async function careful(file: VersionedFile, work: () => Promise<void>): Promise<void> {
    if (disposal) return;
    try {
      await work();
    } catch (error) {
      if (stopped()) return;
      console.warn("[file-history]", file.path, error);
      await waitAgain(file);
    }
  }

  /** The month after which the versions of a file that is gone go starts now,
   *  or `from` then; the days on which Yore ran since are counted from now. */
  async function waitAgain({ id, goneAt }: VersionedFile, from = Date.now()): Promise<void> {
    if (goneAt !== null)
      await store.run((tx) => {
        if (tx.file(id)?.goneAt === goneAt) tx.setGone(id, from);
      });
  }

  /** Whether a file that was found to be gone may be there after all: looked
   *  at anew right before its versions go for good. Yes, unless the folder it
   *  was in is there, and it is not in it by its inode, its date and size, or
   *  what its last version holds. Null: that would take too long. */
  async function mayBeThere(file: VersionedFile, look: LastLook): Promise<boolean | null> {
    const { ops } = filesOf();
    const folder = folderOf(file.path);
    const info = await ops.stat(folder);
    if (info?.kind !== "directory" || volumeOf(info) !== file.device) return true;
    if (await filesOf().mayBeWhereItWas(file)) return true;
    // (A link where it was: it may have been moved, and that left behind.)
    const leads = ops.realPath?.(file.path).then(
      () => true,
      () => false,
    );
    if ((await leads) === false) return true;
    const last = await store.run((tx) => {
      const newest = newestOf(tx, file.id);
      const hashes = newest ? tx.contentOf(newest.vid) : [];
      const [first] = hashes;
      return (
        newest && {
          size: newest.size,
          isClone: tx.cloneOf(newest.vid) !== null,
          hashes,
          first: first ? tx.chunk(first) : null,
        }
      );
    });
    const items = look.lists.get(folder) ?? (await ops.list(folder));
    look.lists.set(folder, items);
    const [any] = items;
    // (Encrypted, it may not show what it has.)
    if (any && options.foreign?.(join(folder, any.name))) return true;
    const alike: string[] = [];
    for (const { name, stat } of items) {
      const path = join(folder, name);
      if (stat.link && path === file.path) return true;
      if (stat.kind !== "file" || stat.link) continue;
      if (signatureOf(stat) === file.signature) return true;
      if (stat.size !== last?.size) continue;
      if (stat.size === 0) return true;
      alike.push(path);
    }
    if (!last || !alike.length) return false;
    // (A large file is not read for this: another of its size is doubt enough.)
    if (last.isClone) return true;
    const start = last.first && (await decodeChunk(last.first.data, last.first.enc));
    for (const path of alike) {
      if (isLate(look)) return null;
      if (start) {
        const theirs = look.starts.get(path) ?? (await ops.readAt(path, 0, LOOK_START));
        look.starts.set(path, theirs);
        const most = Math.min(start.length, theirs.length);
        if (!sameBytes(start.subarray(0, most), theirs.subarray(0, most))) continue;
      }
      const hashes = await hashesOf(path, look);
      if (!hashes) return null;
      if (hashes.length === last.hashes.length && hashes.every((one, i) => one === last.hashes[i]))
        return true;
    }
    return false;
  }

  const isLate = (look: LastLook) => stopped() || performance.now() > look.until;

  /** The ids of the chunks of the file at `path`; null when it gets late. */
  async function hashesOf(path: string, look: LastLook): Promise<readonly string[] | null> {
    const known = look.hashes.get(path);
    if (known) return known;
    const hashes = await chunksOf(await filesOf().ops.read(path), () => isLate(look));
    if (!hashes) return null;
    look.hashes.set(path, hashes);
    return hashes;
  }

  /** After a last look the versions without a name of a file that is gone go
   *  for good. Any doubt, and the month starts anew; no time for it, and it is
   *  looked for again on another day. */
  async function letGo(file: VersionedFile, look: LastLook): Promise<void> {
    const there = await mayBeThere(file, look);
    if (stopped()) return;
    if (there) return waitAgain(file);
    if (there === null) return waitAgain(file, file.goneAt ?? undefined);
    await step(async () => {
      if (await filesOf().mayBeWhereItWas(file)) return waitAgain(file);
      await store.run(async (tx) => {
        // (Another program may have found it.)
        if (tx.file(file.id)?.goneAt !== file.goneAt) return;
        const kept = await tx.versionMeta(file.id);
        for (const { vid, label } of kept) if (!label) await tx.deleteVersion(vid);
        if (!kept.some(({ label }) => label)) tx.forget([file.id]);
      });
    });
  }

  /** Looks for a file the store knows. True for one that another program
   *  deleted for certain, a month ago: only what has a name stays of it
   *  (`letGo`). */
  async function askAfter(file: VersionedFile, now: number, lists: FolderLists): Promise<boolean> {
    const at = await whereIs(file, lists);
    if (at.state === "here") {
      if (at.path !== file.path)
        await store.run((tx) => {
          tx.setPath(file.id, at.path);
        });
      return false;
    }
    if (at.state !== "gone") {
      if (isLongGone(file, now)) await waitAgain(file);
      return false;
    }
    // The file at its place may be the same one, saved anew; also when no new
    // versions are made of it (a key's name, too large).
    const { path } = file;
    const stat = await filesOf().ops.stat(path);
    if (stat?.kind === "file" && !stat.link?.broken && stat.createdAt !== undefined) {
      await adopt({ id: filesOf().idAt(path, stat), path, stat });
      if (await store.run((tx) => tx.file(file.id) === null)) return false;
    }
    return isLongGone(file, now);
  }

  async function fileNow(id: string): Promise<FileMoment | null> {
    const path = await filesOf().pathOf(id);
    const stat = path === null ? null : await filesOf().ops.stat(path);
    return path !== null && stat && (await keeps(path, stat)) ? moment(id, path, stat) : null;
  }

  // ── What the filesystem calls ────────────────────────────────────────
  async function keeps(path: string, stat: RealStat): Promise<boolean> {
    // With no birth time nothing says that a file is the same one tomorrow.
    if (stat.kind !== "file" || stat.createdAt === undefined) return false;
    const { ops } = filesOf();
    const home = ops.homeDirectory();
    try {
      // Where it really is: a link, or a folder that is one, may lead to keys.
      const [real, realHome] = await Promise.all(
        [path, home].map(async (at) => (await ops.realPath?.(at)) ?? at),
      );
      if (
        keepsSecrets(path, home) ||
        keepsSecrets(real ?? path, realHome ?? home) ||
        options.foreign?.(real ?? path)
      )
        return false;
      const start = await ops.readAt(path, 0, KEY_LINE).catch(() => null);
      // (By its real name too: a link to a key has any.)
      return start
        ? !isSecret(path, start) && !isSecret(real ?? path, start)
        : !isNamedKey(path) && !isNamedKey(real ?? path);
    } catch (error) {
      console.warn("[file-history] no versions are kept of", path, error);
      return false;
    }
  }

  async function moment(id: string, path: string, stat: RealStat): Promise<FileMoment> {
    const file = { id, path, stat };
    if (!(await keeps(path, stat))) return { ...file, content: null };
    if (isLarge(stat)) return { ...file, ...(await cloneAt(path, stat)) };
    return { ...file, content: await contentAt(filesOf(), path, stat) };
  }

  async function closing<T>(file: FileMoment | null, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } finally {
      file?.content?.close();
    }
  }

  async function countSave(
    save: FileSave,
    { sid, own, now }: { sid: string | null; own: boolean; now: number },
  ): Promise<void> {
    const { id, path, before, after, bytes, context } = save;
    await adopt({ id, path, stat: before?.stat ?? after });
    if (
      before &&
      bytes instanceof Uint8Array &&
      before.stat.size === bytes.length &&
      bytes.length <= COMPARE_MOST
    ) {
      const old = await before.content?.read();
      if (old && sameBytes(old, bytes)) {
        await store.run((tx) => {
          if (tx.file(id)) tx.putFile(fileRow(id, path, after));
        });
        return;
      }
    }
    const { kept } = await keep(before, async (tx) => {
      const prior = before && (await liveOf(tx, before));
      const session = await resolveWriteSession(tx, id, {
        sid,
        source: context?.source ?? options.source ?? "unknown",
        now,
        tab: store.owner,
      });
      await recordWrite(tx, prior, recordOf({ id, path, stat: after }, true), {
        session,
        now,
        own,
        ...(context?.force ? { force: true } : {}),
        ...(context?.reason ? { reason: context.reason } : {}),
      });
      tx.putFile(fileRow(id, path, after));
    });
    const clone = before?.content?.clone;
    if (clone === undefined && !before?.unkept) return;
    // The clones there were are of a file that is another now, and hold more.
    // (Of one that could not be cloned the ledger made no version to lose.)
    let isLost = !kept || before?.unkept === true;
    if (clone === undefined || !taken.has(clone)) {
      const count = async () => (await store.run((tx) => tx.versionMeta(id))).length;
      const had = await count();
      await fit(id);
      isLost ||= had > 0 && !(await count());
    }
    if (isLost) await tellNoneKept(id, path);
  }

  /** Tells the user, once for each file, that a save left no version of what it
   *  replaced. (That the disk is almost full is said once for all files.) */
  async function tellNoneKept(id: string, path: string): Promise<void> {
    if ((await isLow()) || !(await store.run((tx) => tx.firstTold(id)))) return;
    options.tell?.(`“${nameOf(path)}” is too large to keep its earlier version.`);
  }

  /** Keeps the file as it is now, or says why that cannot be. */
  function keepNow(
    file: FileMoment,
    reason: "checkpoint" | "restore",
    label: string | null,
  ): Promise<VersionListRow> {
    return closing(file, async () => {
      if (!file.content && !(await keeps(file.path, file.stat)))
        throw new YoreError(NONE_KEPT, "ENOTSUP");
      if (file.unkept) throw new YoreError(TOO_LARGE, "ENOTSUP");
      await adopt(file);
      const { answer: vid, kept } = await keep(file, async (tx) =>
        captureLive(tx, await liveOf(tx, file), reason, Date.now(), label),
      );
      const version =
        vid === null
          ? undefined
          : await store.run((tx) => (tx.hasContent(vid) ? tx.getVersion(vid) : undefined));
      if (kept && version) return listRow(version);
      if (low) throw new YoreError(LOW_SPACE, "ENOSPC");
      throw !kept && file.content?.clone !== undefined
        ? new YoreError(TOO_LARGE, "ENOTSUP")
        : new YoreError(`${file.path} was changed while it was read`, "ECHANGED");
    });
  }

  const history: RealFileHistory = {
    keeps,
    moment,
    changed,
    saved(save) {
      const now = Date.now();
      const { context } = save;
      const sid = context?.session ?? context?.sessionFor?.(save.id) ?? null;
      const own = isOwnWrite(context, save.id);
      if (waiting >= WAITING_MOST) {
        save.before?.content?.close();
        failed = "the store of versions does not answer.";
        return;
      }
      waiting++;
      enqueue(() =>
        closing(save.before, () => countSave(save, { sid, own, now })).finally(() => {
          waiting--;
        }),
      );
    },
    moved(from, to, file) {
      enqueue(() =>
        closing(file ?? null, async () => {
          const known = await store.run((tx) => {
            tx.movePaths(from, to);
            return file !== undefined && tx.file(file.id) !== null;
          });
          if (file && known)
            await keep(file, async (tx) => {
              await captureLive(tx, await liveOf(tx, file), "rename", Date.now());
            });
        }),
      );
    },
    carried(id, path, stat) {
      enqueue(() =>
        store.run((tx) => {
          if (tx.file(id)) tx.putFile(fileRow(id, path, stat));
        }),
      );
    },
    replaced(id) {
      enqueue(() =>
        store.run((tx) => {
          const known = tx.file(id);
          if (known) tx.putFile({ ...known, signature: "" });
        }),
      );
    },
    removed(ids) {
      enqueue(async () => {
        if (await store.run((tx) => tx.forget(ids))) await store.giveBack();
      });
    },

    async versions(id) {
      await Promise.race([tail, pause(LIST_WAIT_MS)]);
      try {
        const rows = await store.run((tx) => tx.listVersions(id));
        return rows.map(listRow).sort((a, b) => b.ts - a.ts || b.vid - a.vid);
      } catch (error) {
        // `notice` says so.
        failed = message(error);
        return [];
      }
    },
    async sessions(id) {
      const rows = await store.run((tx) => tx.sessionsOf(id)).catch(() => []);
      return rows.map(sessionInfo).sort((a, b) => b.startedAt - a.startedAt);
    },
    async read(id, vid) {
      const found = await contentOf(id, vid);
      if (!found) return null;
      const { version, content } = found;
      const { name, mime } = version.snapshot;
      return {
        row: listRow(version),
        name: typeof name === "string" ? name : "",
        mime: typeof mime === "string" ? mime : "application/octet-stream",
        content,
      };
    },
    checkpoint: (file, label) => asked(() => keepNow(file, "checkpoint", label)),
    secure: (file) =>
      asked(async () => {
        const { vid } = await keepNow(file, "restore", null);
        const clone = await store.run((tx) => tx.cloneOf(vid));
        if (clone !== null) await clones?.sync(clone);
        await store.sync();
      }),
    label: (id, vid, label) =>
      asked(async () => {
        const row = await store.run((tx) => labelVersion(tx, id, vid, label, Date.now()));
        return row && listRow(row);
      }),
    delete: (id, vid) =>
      asked(async () => {
        await store.run(async (tx) => {
          if ((await tx.getVersion(vid))?.recordId === id) await tx.deleteVersion(vid);
        });
        await store.giveBack();
      }),
    clear: (id) =>
      asked(async () => {
        const ids = id === undefined ? await store.run((tx) => tx.filesWithHistory()) : [id];
        // One at a time: another program's save waits for one file's only.
        for (const one of ids)
          await store.run(async (tx) => {
            await clearVersions(tx, one);
            tx.forgetLetGo(one);
          });
        await store.giveBack();
      }),
    async usage() {
      if (Number.isNaN(homeDevice)) await findHome();
      await weighAll(await store.run((tx) => tx.allClones()));
      const { sizes, known } = await store.run((tx) => {
        const all = tx.sizes();
        const files = new Map<string, VersionedFile>();
        for (const { recordId } of all) {
          const file = files.has(recordId) ? null : tx.file(recordId);
          if (file) files.set(recordId, file);
        }
        return { sizes: all, known: files };
      });
      const { bytes, namedBytes, records } = usageOf(sizes);
      const found: HistoryFile[] = [];
      const lists: FolderLists = new Map();
      for (const { recordId, ...kept } of records) {
        const file = known.get(recordId);
        if (!file) continue;
        const now = await whereIs(file, lists);
        found.push({
          id: recordId,
          path: now.state === "here" ? now.path : file.path,
          state: now.state === "lost" ? "gone" : now.state,
          ...kept,
        });
      }
      return { bytes, namedBytes, limit: cap, files: found };
    },
    async earlier(file) {
      if (Number.isNaN(homeDevice)) await findHome();
      const others = await earlierThan(file);
      return store.run((tx) => others.reduce((sum, { id }) => sum + tx.listVersions(id).length, 0));
    },
    takeOver: (file) =>
      asked(async () => {
        const others = await earlierThan(file);
        await store.run((tx) => {
          for (const other of others) tx.rename(other.id, file.id);
        });
      }),
    give: (id, to, stat) =>
      asked(() =>
        store.run(async (tx) => {
          tx.rename(id, to.id);
          tx.putFile(fileRow(to.id, to.path, stat));
          // The file is its newest version.
          const state = await tx.getState(to.id);
          const newest = newestOf(tx, to.id);
          if (state && newest)
            await tx.putState({ ...state, capturedVid: newest.vid, capturedRev: state.rev });
        }),
      ),
    bring: (file, { ts: said, name, reason, label, bytes }) =>
      asked(async () => {
        if (bytes.length >= LARGEST || !(await keeps(file.path, file.stat))) return false;
        // None of what was kept here goes to make room, now or for the next
        // few versions: what comes fills the store to its half, named or not.
        if (roomToBring < bytes.length)
          roomToBring = cap / 2 - (await store.run((tx) => tx.storedBytes()));
        if (roomToBring < bytes.length) return false;
        roomToBring -= bytes.length;
        // The time is somebody's word, and the newest stay longest.
        const ts = Math.min(said, Date.now());
        await adopt(file);
        const then = { ...file.stat, size: bytes.length, modifiedAt: ts };
        const content = { read: () => Promise.resolve(bytes), close() {} };
        const { kept } = await keep({ ...file, content }, async (tx) => {
          if (tx.listVersions(file.id).some((one) => one.ts === ts && one.size === bytes.length))
            return;
          if (!tx.file(file.id)) tx.putFile(fileRow(file.id, file.path, file.stat));
          await tx.addVersion({
            recordId: file.id,
            ts,
            size: bytes.length,
            snapshot: recordOf(
              { ...file, path: join(folderOf(file.path), name), stat: then },
              true,
            ),
            session: null,
            reason,
            label,
          });
        });
        return kept;
      }),
    aside: (file, bytes, context) =>
      asked(async () => {
        if (bytes.length >= LARGEST || !(await keeps(file.path, file.stat)))
          throw new YoreError(
            isLarge(file.stat) || bytes.length >= LARGEST ? TOO_LARGE : NONE_KEPT,
            "ENOTSUP",
          );
        await adopt(file);
        const mine = { ...file.stat, size: bytes.length, modifiedAt: Date.now() };
        const content = { read: () => Promise.resolve(bytes), close() {} };
        const session = context?.session ?? context?.sessionFor?.(file.id) ?? null;
        const { kept, answer: vid } = await keep({ ...file, content }, async (tx) => {
          if (!tx.file(file.id)) tx.putFile(fileRow(file.id, file.path, file.stat));
          const text = recordOf({ ...file, stat: mine }, true);
          return keepAside(tx, text, session, mine.modifiedAt);
        });
        if (!kept) throw new YoreError(LOW_SPACE, "ENOSPC");
        await store.sync();
        await replaceAside(file.id, context, context?.answer === "theirs" ? null : vid);
      }),
    asideSaved: (id, context) => asked(() => replaceAside(id, context, null)),
    async isOwn(id, stat, readAt) {
      await Promise.race([tail, pause(LIST_WAIT_MS)]);
      return store
        .run(async (tx) => {
          if (tx.file(id)?.signature !== signatureOf(stat)) return false;
          const state = await tx.getState(id);
          return state?.lastOwn === true && !othersWroteSince(state, readAt);
        })
        .catch(() => false);
    },
    was: (file, old) =>
      asked(() =>
        closing(old, async () => {
          const { id, path, stat } = file;
          if (old.stat.size >= LARGEST || !(await keeps(path, stat))) return false;
          const bytes = await old.content?.read();
          if (!bytes || isPrivateKey(bytes)) return false;
          const now = stat.size === bytes.length ? await file.content?.read() : null;
          await adopt(file);
          // (The time is another program's word.)
          const ts = Math.min(old.stat.modifiedAt, Date.now());
          const content = { read: () => Promise.resolve(bytes), close() {} };
          // Saved with nothing changed, it is no version of its own.
          if (!now || !sameBytes(now, bytes)) {
            // (One that is kept already. Its time alone does not say so.)
            const alike = await store.run((tx) =>
              [id, old.id]
                .flatMap((one) => tx.listVersions(one))
                .filter((one) => one.ts === ts && one.size === bytes.length)
                .map(({ vid }) => tx.contentOf(vid)),
            );
            const chunks = alike.length ? await chunksOf(bytes) : [];
            const isThere = alike.some(
              (one) => one.length === chunks.length && one.every((it, i) => it === chunks[i]),
            );
            const { kept } = await keep({ ...file, content }, async (tx) => {
              if (isThere) return;
              if (!tx.file(id)) tx.putFile(fileRow(id, path, stat));
              await tx.addVersion({
                recordId: id,
                ts,
                size: bytes.length,
                snapshot: recordOf({ id, path, stat: { ...old.stat, modifiedAt: ts } }, true),
                session: null,
                reason: "burst",
                label: null,
              });
            });
            if (!kept) return false;
          }
          if (old.id !== id)
            await store.run((tx) => {
              tx.rename(old.id, id);
              tx.setPath(id, path);
            });
          return true;
        }),
      ),
    begin: (file, { app, participants }) =>
      asked<SessionInfo>((answer) =>
        closing(file, async () => {
          await adopt(file);
          // Whoever opened the file does not wait for its first version.
          const { answer: row } = await keep(
            file,
            async (tx) =>
              beginSession(tx, await liveOf(tx, file), {
                app,
                now: Date.now(),
                tab: store.owner,
                participants: participants ?? options.participants?.() ?? [],
                captureOpen: file.content !== null,
              }),
            {
              counted: (opened) => {
                answer(sessionInfo(opened));
              },
            },
          );
          return sessionInfo(row);
        }),
      ),
    end: (id, sid, file) =>
      asked<undefined>((answer) =>
        closing(file, async () => {
          if (file) await adopt(file);
          await keep(
            file,
            async (tx) => {
              const live = file && (await liveOf(tx, file));
              await endSession(tx, sid, live, { now: Date.now() });
              await pruneRecord(tx, id, Date.now());
            },
            {
              counted: () => {
                answer(undefined);
              },
            },
          );
          return undefined;
        }),
      ),
    addParticipants: (sid, people) =>
      asked(() => store.run((tx) => addParticipants(tx, sid, people))),
    async notice(id) {
      if (failed !== null) return `No new versions are kept: ${failed}`;
      try {
        const path = await filesOf().pathOf(id);
        const stat = path === null ? null : await filesOf().ops.stat(path);
        if (path !== null && stat) {
          if (!(await keeps(path, stat))) return NONE_KEPT;
          if (isLarge(stat)) {
            // Only trying says whether it can be cloned.
            const file = await cloneAt(path, stat);
            file.content?.close();
            if (file.unkept) return TOO_LARGE;
          }
        }
        if (await isLow()) return LOW_SPACE;
        const letGoAt = await store.run((tx) => tx.file(id)?.letGoAt ?? null);
        return letGoAt === null ? null : "Older versions were deleted to save space.";
      } catch (error) {
        return `The versions can't be read: ${message(error)}`;
      }
    },
  };

  return {
    attach(attaching) {
      if (!files)
        sweeping = setTimeout(() => {
          sweeping = null;
          void sweep()
            .catch((error: unknown) => {
              if (!stopped()) console.warn("[file-history]", error);
            })
            .finally(() => options.sweep?.done?.());
        }, options.sweep?.afterMs ?? SWEEP_AFTER_MS);
      files = attaching;
      if (Number.isNaN(homeDevice)) enqueue(findHome);
      return history;
    },
    dispose: (): Promise<void> =>
      (disposal ??= (async () => {
        if (sweeping) clearTimeout(sweeping);
        const settled = async () => {
          await Promise.all(
            [...due.values()].map((one) => {
              clearTimeout(one.timer);
              return one.look();
            }),
          );
          for (let last = null; last !== tail; ) {
            last = tail;
            await last;
          }
        };
        let stopWaiting = () => {};
        const enough = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, DISPOSE_WAIT_MS);
          stopWaiting = () => {
            clearTimeout(timer);
          };
        });
        await Promise.race([settled(), enough]);
        stopWaiting();
        if (idle) clearTimeout(idle);
        await disposeChunkWorker();
        await store.dispose();
      })()),
  };
}
