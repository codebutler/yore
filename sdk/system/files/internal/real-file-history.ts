// The history of real files: which versions are kept, and when. The policy is
// the one Yore's own disk has (version-ledger.ts over versions-policy.ts);
// what differs is what a real file is.
//
// A save replaces the file and is done: it never waits for its history, and
// is a save without one when the store is full, broken or slow. So the old
// file is held open before the save, and everything else happens after it, one
// thing after another in this program. First the save is accounted for in one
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

import { YoreError } from "../../../std/errors.ts";
import type { RealStat } from "../../../platform/real-files.ts";
import { encodeStreams, disposeChunkWorker } from "./chunk-client.ts";
import { decodeChunk, encodeStream, type EncodedChunk } from "./chunk-codec.ts";
import type { SessionInfo, SessionParticipant, VersionListRow } from "./file-records.ts";
import { mimeForName } from "./mime.ts";
import type {
  FileContent,
  FileMoment,
  FileSave,
  RealFileHistory,
  RealFileVersions,
  VersionedFiles,
} from "./real-file-versions.ts";
import {
  addParticipants,
  beginSession,
  captureLive,
  endSession,
  labelVersion,
  pruneRecord,
  recordWrite,
  resolveWriteSession,
  type LedgerRecord,
  type LedgerVersion,
} from "./version-ledger.ts";
import type { RealFileVersionStore, VersionTransaction } from "./version-store.ts";
import { lettingGoOrder, VERSIONS_CAP } from "./versions-cap.ts";
import { SESSION_PROTECT_MS, sessionsToSweep, type SessionRow } from "./versions-policy.ts";

/** Whose session a change another program made is (app-face.ts names it). */
export const OUTSIDE_APP = "outside";

/** A larger file's versions are not kept: a disc, a machine's disk. */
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
/** The files a sweep asks after, of those with no recent version. */
const SWEEP_FILES = 200;
/** How long the end of the program waits for the last versions. */
const DISPOSE_WAIT_MS = 10_000;

export interface RealFileHistoryOptions {
  readonly store: RealFileVersionStore;
  /** Whose a save is that names no window and no app. */
  readonly source?: string;
  /** Who a session is recorded with. */
  readonly participants?: () => SessionParticipant[];
  /** The most the versions of all files take. */
  readonly cap?: number;
}

const NO_ROOM =
  "No new versions are kept: the named versions fill the space for versions. Remove some, or their names.";

const signatureOf = (stat: RealStat) => `${String(stat.modifiedAt)}:${String(stat.size)}`;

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
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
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
  const bytes = await ops.read(path).catch(() => null);
  return bytes && { read: () => Promise.resolve(bytes), close() {} };
}

export function createRealFileVersions(options: RealFileHistoryOptions): RealFileVersions {
  const { store, cap = VERSIONS_CAP } = options;
  let files: VersionedFiles | null = null;
  let tail: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | null = null;
  /** Why the last version could not be kept, until one can be again. */
  let failed: string | null = null;
  let unchecked = CAP_CHECK_BYTES;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let sweeping: ReturnType<typeof setTimeout> | null = null;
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

  /** Lets versions go until all of them fit; false when `made`, the last one,
   *  had to go too: the named ones leave no room. */
  function makeRoom(made: number): Promise<boolean> {
    return store.run((tx) => {
      let fits = true;
      let bytes = tx.storedBytes();
      if (bytes > cap)
        for (const vid of lettingGoOrder(tx.capRows())) {
          if (bytes <= cap) break;
          bytes -= tx.letGo(vid, Date.now());
          if (vid === made) fits = false;
        }
      const full = !fits || bytes > cap;
      if (tx.isFull() !== full) tx.setFull(full);
      unchecked = full ? CAP_CHECK_BYTES : 0;
      return fits;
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
      let content = chunks ?? null;
      if (!content) {
        const bytes = await file.content?.read();
        content = bytes ? await encode(bytes) : null;
      }
      kept = await write(file.id, vid, content);
    }
    failed = null;
    if (file) filesOf().changed(file.id);
    return { answer, kept };
  }

  // ── Which file is it ─────────────────────────────────────────────────
  /** Another program that saves a file may put a new one in its place, and
   *  that has an id of its own. What was kept of the file that was there, and
   *  is nowhere now, is its history. */
  async function adopt({ id, path }: Pick<FileMoment, "id" | "path">): Promise<void> {
    if (adopted.has(id)) return;
    const others = await store.run((tx) => (tx.file(id) ? [] : tx.filesAt(path)));
    for (const other of others)
      if ((await filesOf().pathOf(other.id)) === null)
        await store.run((tx) => {
          tx.rename(other.id, id);
        });
    adopted.add(id);
  }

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
    tx.putFile(file.id, file.path, signatureOf(file.stat));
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
    const bytes = await file.content?.read();
    if (!bytes) return;
    const chunks = await encode(bytes);
    looked.set(file.path, Date.now());
    if (last.length === chunks.length && chunks.every((chunk, i) => chunk.hash === last[i])) {
      // Only its date is another.
      await store.run((tx) => {
        tx.putFile(file.id, file.path, signature);
      });
      return;
    }
    await keep(
      file,
      async (tx) => {
        if (!(await countOutside(tx, file, app))) return;
        tx.putFile(file.id, file.path, signature);
        await captureLive(tx, recordOf(file, true), "burst", Date.now());
      },
      { chunks },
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
          if (!stat || !keeps(stat)) return;
          const file = await moment(filesOf().idAt(path, stat), path, stat);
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
  async function sweep(): Promise<void> {
    const now = Date.now();
    const found = await store.run((tx) => ({
      sessions: tx.openSessions(),
      unfinished: tx.unfinished(),
      quiet: tx.quietFiles(now - SESSION_PROTECT_MS, SWEEP_FILES),
    }));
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
      const file = row && !row.implicit ? await fileNow(row.recordId) : null;
      await closing(file, () =>
        keep(file, async (tx) => {
          const live = file && (await liveOf(tx, file));
          await endSession(tx, sid, live, { now, reason: endReason, endedAt });
        }),
      );
    }
    // A file that another program deleted, a month after its last version.
    // (One on a drive that is not here has no folder either.)
    for (const { id, path } of found.quiet) {
      if ((await filesOf().pathOf(id)) !== null) continue;
      const { ops } = filesOf();
      const folder = path.slice(0, path.lastIndexOf("/")) || "/";
      if ((await ops.stat(path)) || !(await ops.stat(folder))) continue;
      await store.run((tx) => {
        tx.forgetPath(path);
      });
    }
  }

  async function fileNow(id: string): Promise<FileMoment | null> {
    const path = await filesOf().pathOf(id);
    const stat = path === null ? null : await filesOf().ops.stat(path);
    return path !== null && stat && keeps(stat) ? moment(id, path, stat) : null;
  }

  // ── What the filesystem calls ────────────────────────────────────────
  function keeps(stat: RealStat): boolean {
    // With no birth time nothing says that a file is the same one tomorrow.
    return stat.kind === "file" && stat.createdAt !== undefined && stat.size < LARGEST;
  }

  async function moment(id: string, path: string, stat: RealStat): Promise<FileMoment> {
    const content = keeps(stat) ? await contentAt(filesOf(), path, stat) : null;
    return { id, path, stat, content };
  }

  async function closing<T>(file: FileMoment | null, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } finally {
      file?.content?.close();
    }
  }

  async function countSave(save: FileSave, sid: string | null, now: number): Promise<void> {
    const { id, path, before, after, bytes, context } = save;
    await adopt(save);
    if (before && before.stat.size === bytes.length && bytes.length <= COMPARE_MOST) {
      const old = await before.content?.read();
      if (old && sameBytes(old, bytes)) {
        await store.run((tx) => {
          if (tx.file(id)) tx.putFile(id, path, signatureOf(after));
        });
        return;
      }
    }
    await keep(before, async (tx) => {
      const prior = before && (await liveOf(tx, before));
      const session = await resolveWriteSession(tx, id, {
        sid,
        source: context?.source ?? options.source ?? "unknown",
        now,
        tab: store.owner,
      });
      await recordWrite(tx, prior, recordOf({ id, path, stat: after }, keeps(after)), {
        session,
        now,
        ...(context?.force ? { force: true } : {}),
        ...(context?.reason ? { reason: context.reason } : {}),
      });
      tx.putFile(id, path, signatureOf(after));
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
      enqueue(() => closing(save.before, () => countSave(save, sid, now)));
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
          if (tx.file(id)) tx.putFile(id, path, signatureOf(stat));
        }),
      );
    },
    removed(path) {
      enqueue(() =>
        store.run((tx) => {
          tx.forgetPath(path);
        }),
      );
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
      const found = await store.run(async (tx) => {
        const version = await tx.getVersion(vid);
        return version?.recordId === id && tx.hasContent(vid)
          ? { version, hashes: tx.contentOf(vid) }
          : null;
      });
      if (!found) return null;
      const { version, hashes } = found;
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
      const { name, mime } = version.snapshot;
      return {
        row: listRow(version),
        name: typeof name === "string" ? name : "",
        mime: typeof mime === "string" ? mime : "application/octet-stream",
        bytes,
      };
    },
    checkpoint: (file, label) =>
      asked(() =>
        closing(file, async () => {
          await adopt(file);
          const { answer: vid, kept } = await keep(file, async (tx) =>
            captureLive(tx, await liveOf(tx, file), "checkpoint", Date.now(), label),
          );
          const { version, full } = await store.run(async (tx) => ({
            version: vid === null ? undefined : await tx.getVersion(vid),
            full: tx.isFull(),
          }));
          if (kept && version) return listRow(version);
          throw full
            ? new YoreError(NO_ROOM, "ENOSPC")
            : new YoreError(`${file.path} was changed while it was read`, "ECHANGED");
        }),
      ),
    label: (id, vid, label) =>
      asked(async () => {
        const row = await store.run((tx) => labelVersion(tx, id, vid, label, Date.now()));
        return row && listRow(row);
      }),
    delete: (id, vid) =>
      asked(() =>
        store.run(async (tx) => {
          if ((await tx.getVersion(vid))?.recordId === id) await tx.deleteVersion(vid);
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
        const { full, letGoAt } = await store.run((tx) => ({
          full: tx.isFull(),
          letGoAt: tx.file(id)?.letGoAt ?? null,
        }));
        if (full) return NO_ROOM;
        return letGoAt === null
          ? null
          : "Older versions were let go, to stay within the space for versions.";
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
          enqueue(sweep);
        }, SWEEP_AFTER_MS);
      files = attaching;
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
