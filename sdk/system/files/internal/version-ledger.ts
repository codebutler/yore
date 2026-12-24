// The version ledger — the capture engine of the VFS version history.
//
// user-fs-core.ts runs it inside the storage transaction of the write it
// snapshots, over IndexedDB or SQLite `LedgerStore`s; the bun tests run the SAME
// code over an in-memory store with an injected clock (version-ledger.test.ts),
// so autosave loops, scripts writing in a loop, overlapping sessions and
// app switches are all exercised headless. Every decision is delegated to
// the pure policy in versions-policy.ts; this module only sequences the
// reads and writes. It must only await the store's own requests (an IDB
// transaction auto-commits on any other await) — so no timers, no fetches.
//
// Vocabulary:
//   - a VERSION is a snapshot of a record's content, attributed to the
//     session whose write produced that content (`session`), with the
//     reason it was kept and an optional user label (a named version);
//   - a SESSION is one app working on one file from open to close
//     (versions-policy.ts SessionRow). Explicit sessions come from document
//     windows and `beginSession`; a write outside any lands in an implicit
//     session per source, ended by quiet.

import {
  contentChanged,
  continuesBurst,
  freshVersionState,
  implicitSessionLive,
  orphanEndTime,
  payloadSize,
  protectedBoundaryVids,
  pruneVersions,
  sessionsToForget,
  sessionsToSweep,
  shouldCapturePrior,
  type CaptureReason,
  type PruneRow,
  type RecordVersionState,
  type SessionEndReason,
  type SessionParticipantRow,
  type SessionRow,
} from "./versions-policy.ts";

/** The part of a record the ledger reads. */
export interface LedgerRecord {
  id: string;
  type: string;
  modifiedAt: number;
  versioning?: boolean;
  [key: string]: unknown;
}

/** One stored version. */
export interface LedgerVersion {
  vid: number;
  recordId: string;
  /** When its content was written (the record's modifiedAt then). */
  ts: number;
  size: number;
  snapshot: LedgerRecord;
  /** The session whose write produced this content (null: unknown). */
  session?: string | null;
  reason?: string;
  /** A user's name for it: a named version, never pruned. */
  label?: string | null;
}

export interface LedgerStore {
  newId(): string;
  getState(recordId: string): Promise<RecordVersionState | undefined>;
  putState(state: RecordVersionState): Promise<void>;
  addVersion(row: Omit<LedgerVersion, "vid">): Promise<number>;
  getVersion(vid: number): Promise<LedgerVersion | undefined>;
  putVersion(row: LedgerVersion): Promise<void>;
  deleteVersion(vid: number): Promise<void>;
  /** Retention metadata of every version of a record. */
  versionMeta(recordId: string): Promise<PruneRow[]>;
  getSession(sid: string): Promise<SessionRow | undefined>;
  putSession(row: SessionRow): Promise<void>;
  deleteSession(sid: string): Promise<void>;
  sessionsOf(recordId: string): Promise<SessionRow[]>;
}

function versionable(rec: LedgerRecord | null | undefined): rec is LedgerRecord {
  return !!rec && rec.type !== "folder" && rec.versioning !== false;
}

async function stateFor(store: LedgerStore, rec: LedgerRecord): Promise<RecordVersionState> {
  return (await store.getState(rec.id)) ?? freshVersionState(rec.id, rec.modifiedAt || 0);
}

/** Drop what retention no longer keeps. Session boundaries are protected;
 *  named versions are never dropped. */
export async function pruneRecord(store: LedgerStore, recordId: string, now: number) {
  const meta = await store.versionMeta(recordId);
  const sessions = await store.sessionsOf(recordId);
  const protectedVids = protectedBoundaryVids(sessions, now);
  const drop = pruneVersions(meta, now, { protectedVids });
  for (const vid of drop) await store.deleteVersion(vid);
  const gone = new Set(drop);
  const left = meta.filter((v) => !gone.has(v.vid));
  for (const sid of sessionsToForget(sessions, left, now)) await store.deleteSession(sid);
  return drop;
}

/**
 * Keep the record's live state as a version now (an explicit moment),
 * unless that state already is one. Returns its version id, or null for a
 * record that keeps no history. A label names the version: an unnamed
 * version of the same state takes the name; a named one gets a sibling.
 */
export async function captureLive(
  store: LedgerStore,
  live: LedgerRecord,
  reason: CaptureReason,
  now: number,
  label?: string | null,
): Promise<number | null> {
  if (!versionable(live)) return null;
  const state = await stateFor(store, live);
  if (state.capturedRev === state.rev && state.capturedVid != null) {
    const existing = await store.getVersion(state.capturedVid);
    if (existing && existing.recordId === live.id) {
      if (!label) return existing.vid;
      if (!existing.label) {
        await store.putVersion({ ...existing, label });
        return existing.vid;
      }
    }
  }
  const vid = await store.addVersion({
    recordId: live.id,
    ts: live.modifiedAt || now,
    size: payloadSize(live),
    snapshot: { ...live },
    session: state.lastSid,
    reason,
    label: label || null,
  });
  state.capturedRev = state.rev;
  state.capturedVid = vid;
  await store.putState(state);
  await noteImplicitEnd(store, state.lastSid, vid);
  await pruneRecord(store, live.id, now);
  return vid;
}

/**
 * Keep `content` as a version of a record that never held it: what the user
 * gave up for what the record holds. The record's own state is as it was, and
 * is no version by this. Returns the version's id, or null for a record that
 * keeps no history.
 */
export async function keepAside(
  store: LedgerStore,
  content: LedgerRecord,
  session: string | null,
  now: number,
): Promise<number | null> {
  if (!versionable(content)) return null;
  const vid = await store.addVersion({
    recordId: content.id,
    ts: now,
    size: payloadSize(content),
    snapshot: { ...content, modifiedAt: now },
    session,
    reason: "checkpoint",
    label: null,
  });
  await pruneRecord(store, content.id, now);
  return vid;
}

/** Lets a version that `keepAside` made go: the file, or a later one, holds what
 *  it was kept for. One that the user has named since stays. */
export async function dropAside(store: LedgerStore, recordId: string, vid: number): Promise<void> {
  const row = await store.getVersion(vid);
  if (row?.recordId === recordId && !row.label) await store.deleteVersion(vid);
}

// A kept state produced by an implicit session is that session's end state
// until it writes again.
async function noteImplicitEnd(store: LedgerStore, producerSid: string | null, vid: number) {
  if (!producerSid) return;
  const producer = await store.getSession(producerSid);
  if (producer?.implicit) await store.putSession({ ...producer, closeVid: vid });
}

/**
 * The session a write belongs to: the explicit one named (when it is open
 * on this record), else the live implicit session of `source`, else a new
 * implicit one. Stale implicit sessions of the source are ended on the way.
 */
export async function resolveWriteSession(
  store: LedgerStore,
  recordId: string,
  opts: { sid?: string | null; source: string; now: number; tab?: string },
): Promise<SessionRow> {
  if (opts.sid) {
    const s = await store.getSession(opts.sid);
    if (s && s.recordId === recordId && s.endedAt === null) return s;
  }
  let live: SessionRow | null = null;
  for (const s of await store.sessionsOf(recordId)) {
    if (!s.implicit || s.app !== opts.source || s.endedAt !== null) continue;
    if (implicitSessionLive(s, opts.now)) live = s;
    else await store.putSession({ ...s, endedAt: orphanEndTime(s), endReason: "quiet" });
  }
  if (live) return live;
  const row: SessionRow = {
    sid: store.newId(),
    recordId,
    app: opts.source,
    implicit: true,
    tab: opts.tab,
    startedAt: opts.now,
    endedAt: null,
    lastWriteAt: null,
    writes: 0,
    openVid: null,
    closeVid: null,
    participants: [],
  };
  await store.putSession(row);
  return row;
}

/**
 * Account for a write, before the new record is stored. `prior` is the
 * record it replaces (null when it creates one). Captures the prior state
 * when the burst policy (or `force`, for a restore) says so.
 */
export async function recordWrite(
  store: LedgerStore,
  prior: LedgerRecord | null | undefined,
  next: LedgerRecord,
  opts: {
    session: SessionRow;
    now: number;
    force?: boolean;
    reason?: CaptureReason;
    /** See `RecordVersionState.lastOwn`. */
    own?: boolean;
  },
): Promise<{ captured: number | null }> {
  const { session, now } = opts;
  const sid = session.sid;
  const lastOwn = opts.own === true;
  if (!prior) {
    // A new file: nothing came before it, so this session produced it.
    const state = freshVersionState(next.id, now);
    state.lastSid = sid;
    state.lastOwn = lastOwn;
    if (!lastOwn) state.othersAt = next.modifiedAt || now;
    await store.putState(state);
    await store.putSession({ ...session, writes: session.writes + 1, lastWriteAt: now });
    return { captured: null };
  }
  if (!contentChanged(prior, next)) return { captured: null };
  const state = await stateFor(store, prior);
  const input = {
    state,
    sid,
    priorModifiedAt: prior.modifiedAt || 0,
    now,
    force: opts.force,
  };
  const keeps = versionable(prior) && versionable(next);
  const cont = continuesBurst(input);
  let captured: number | null = null;
  if (keeps && shouldCapturePrior(input)) {
    captured = await store.addVersion({
      recordId: prior.id,
      ts: prior.modifiedAt || now,
      size: payloadSize(prior),
      snapshot: { ...prior },
      session: state.lastSid,
      reason: opts.force ? (opts.reason ?? "restore") : "burst",
      label: null,
    });
    state.capturedRev = state.rev;
    state.capturedVid = captured;
    if (state.lastSid !== sid) await noteImplicitEnd(store, state.lastSid, captured);
  }
  // A session's first write: the state it started from is the one just
  // kept (or the one already kept).
  const openVid =
    session.writes === 0 && session.openVid == null && keeps && state.capturedRev === state.rev
      ? state.capturedVid
      : session.openVid;
  state.rev += 1;
  state.lastSid = sid;
  state.lastOwn = lastOwn;
  if (!lastOwn) state.othersAt = next.modifiedAt || now;
  state.lastWriteAt = now;
  if (!cont) state.burstStart = now;
  await store.putState(state);
  await store.putSession({
    ...session,
    openVid,
    writes: session.writes + 1,
    lastWriteAt: now,
  });
  if (captured != null) await pruneRecord(store, prior.id, now);
  return { captured };
}

/** The record keeps versions from now on. What was written to it meanwhile was not
 *  counted, so what it holds is no version, and nobody knows whose it is. */
export async function resumeVersions(store: LedgerStore, recordId: string): Promise<void> {
  const state = await store.getState(recordId);
  if (state) await store.putState({ ...state, rev: state.rev + 1, lastSid: null });
}

/** Open an explicit session on a record: its open state is kept unless
 *  `captureOpen` is false (e.g. a non-versioned folder policy). */
export async function beginSession(
  store: LedgerStore,
  live: LedgerRecord,
  opts: {
    app: string;
    now: number;
    tab?: string;
    participants?: SessionParticipantRow[];
    captureOpen?: boolean;
  },
): Promise<SessionRow> {
  const openVid =
    opts.captureOpen === false ? null : await captureLive(store, live, "open", opts.now);
  const row: SessionRow = {
    sid: store.newId(),
    recordId: live.id,
    app: opts.app,
    implicit: false,
    tab: opts.tab,
    startedAt: opts.now,
    endedAt: null,
    lastWriteAt: null,
    writes: 0,
    openVid,
    closeVid: null,
    participants: opts.participants ?? [],
  };
  await store.putSession(row);
  return row;
}

/** Close a session: its close state is kept. `live` is null when the
 *  record is gone (a draft deleted on close). */
export async function endSession(
  store: LedgerStore,
  sid: string,
  live: LedgerRecord | null,
  opts: { now: number; reason?: SessionEndReason; endedAt?: number },
): Promise<SessionRow | null> {
  const row = await store.getSession(sid);
  if (!row || row.endedAt !== null) return row ?? null;
  let closeVid: number | null = row.closeVid;
  if (live) {
    const state = await store.getState(live.id);
    // A crashed session's close state is its own last write — the live
    // state only when nobody wrote after it.
    if (opts.reason !== "crash" || state?.lastSid === sid) {
      closeVid = await captureLive(store, live, "close", opts.now);
    }
  }
  const ended: SessionRow = {
    ...row,
    closeVid,
    endedAt: opts.endedAt ?? opts.now,
    endReason: opts.reason ?? "close",
  };
  await store.putSession(ended);
  return ended;
}

/** Add people to a session's participants (a collaborator joined). */
export async function addParticipants(
  store: LedgerStore,
  sid: string,
  people: readonly SessionParticipantRow[],
) {
  const row = await store.getSession(sid);
  if (!row) return;
  const list = row.participants.slice();
  for (const p of people) {
    const dup = list.some((q) =>
      p.pubkey && q.pubkey ? q.pubkey === p.pubkey : q.name === p.name && !q.pubkey,
    );
    if (!dup) list.push({ name: p.name, ...(p.pubkey ? { pubkey: p.pubkey } : {}) });
  }
  await store.putSession({ ...row, participants: list });
}

/** Drop every version of a record, named ones too, and the sessions that are
 *  over. What the record is now, and goes on being, is not touched. */
export async function clearVersions(store: LedgerStore, recordId: string): Promise<void> {
  for (const { vid } of await store.versionMeta(recordId)) await store.deleteVersion(vid);
  for (const session of await store.sessionsOf(recordId)) {
    if (session.endedAt !== null) await store.deleteSession(session.sid);
    else await store.putSession({ ...session, openVid: null, closeVid: null });
  }
  const state = await store.getState(recordId);
  if (state) await store.putState({ ...state, capturedVid: null, capturedRev: -1 });
}

/** Name (or, with an empty label, un-name) a version. Returns it. */
export async function labelVersion(
  store: LedgerStore,
  recordId: string,
  vid: number,
  label: string,
  now: number,
): Promise<LedgerVersion | null> {
  const v = await store.getVersion(vid);
  if (!v || v.recordId !== recordId) return null;
  const next = { ...v, label: label.trim() || null };
  await store.putVersion(next);
  // Un-naming returns it to retention.
  if (!next.label) await pruneRecord(store, recordId, now);
  return next;
}

/** End sessions nobody closed (a crashed or reloaded tab, a quiet implicit
 *  session). `liveOf` reads a record's live state for the close capture. */
export async function sweepSessions(
  store: LedgerStore,
  sessions: readonly SessionRow[],
  opts: {
    now: number;
    aliveTabs: ReadonlySet<string> | null;
    liveOf: (recordId: string) => Promise<LedgerRecord | null>;
  },
) {
  const ends = sessionsToSweep(sessions, opts.now, opts.aliveTabs);
  for (const e of ends) {
    const row = sessions.find((s) => s.sid === e.sid);
    if (!row) throw new Error("Session sweep selected an unknown session");
    const live = row.implicit ? null : await opts.liveOf(row.recordId);
    await endSession(store, e.sid, live, {
      now: opts.now,
      reason: e.endReason,
      endedAt: e.endedAt,
    });
  }
  return ends;
}
