// Version-history policy — the pure half of the VFS version store
// (issue #59). user-fs.ts and version-ledger.ts call these at write time;
// keeping them here (no IDB, no DOM, injected clock) keeps the policy
// bun-testable headless.
//
// Model: a content-changing overwrite of an existing userFS record MAY
// snapshot the *prior* record into the `versions` IDB store. These helpers
// decide (a) whether a write counts as a content change, (b) whether that
// change starts a new burst (and so earns a version) or continues one,
// (c) how big a snapshot's payload is, and (d) which versions to drop at
// prune time.
//
// Bursts. An autosaving editor writes every few seconds and a script may
// write in a loop; a version per write buried the useful points under
// hundreds of near-identical ones. A burst of writes by one session keeps
// only its pre-burst state. A write starts a new burst — and captures the
// prior state — when the record has been quiet for QUIET_MS, when the
// current burst has run for MAX_BURST_MS, or when the prior state was
// produced by a DIFFERENT session (another app, another window, a script:
// each version is attributed to the session that wrote it). Explicit
// moments bypass all of this and always capture: a session opening or
// closing, a rename/move, a restore, and `checkpoint()`.

import type { ChunkRef } from "./version-pack.ts";

// Fields that constitute a record's *content* (vs metadata like name,
// parentId, icon, x/y, originalPath — none of which warrant a version).
// `target` counts for aliases; `mime` rides along with byte payloads.
// `forks` is the named-alternate-streams bag (e.g. a classic Mac
// resource fork at forks.rsrc — see user-fs.js) — its bytes are content
// exactly like `blob`. `blobs` is the append-built multi-part payload
// used by vfs.openWrite (see open-write.ts).
const CONTENT_FIELDS = ["body", "blob", "blobs", "file", "target", "mime", "forks"];

// Content policy reads payload keys, not persisted inode invariants.
type ContentRecord = Readonly<Record<string, unknown>>;

// True when any content field differs between the prior and next record.
// Strings/primitives compare by value; Blobs (and the `forks` bag) by
// identity — patch flows spread the existing record, so an untouched
// blob/forks is the same object, and a fork write must install a NEW
// forks object to register as a content change.
// (Exact-compare beats hashing here: no async, no false "unchanged".)
export function contentChanged(
  prev: ContentRecord | null | undefined,
  next: ContentRecord | null | undefined,
) {
  for (const k of CONTENT_FIELDS) {
    const a = prev ? prev[k] : undefined;
    const b = next ? next[k] : undefined;
    if (a === b) continue;
    if (a == null && b == null) continue;
    return true;
  }
  return false;
}

// Approximate byte size of a record's content payload. Inline bodies
// (notes, Paint data: URLs) are ASCII-dominated strings, so length is
// close enough; blobs report exactly.
export function payloadSize(record: ContentRecord | null | undefined) {
  if (!record) return 0;
  let n = 0;
  // The stored byte fields, which the public record type does not declare.
  const { blob, blobs } = record;
  if (Array.isArray(blobs)) {
    for (const b of blobs) {
      if (b && typeof (b as Blob).size === "number") n += (b as Blob).size;
    }
  } else if (blob && typeof (blob as Blob).size === "number") {
    n += (blob as Blob).size;
  } else if (typeof record.body === "string") {
    n += record.body.length;
  }
  // Named alternate streams (forks.rsrc etc.) count toward the budget —
  // they snapshot with the record like any other payload.
  if (record.forks && typeof record.forks === "object") {
    for (const f of Object.values(record.forks)) {
      const size = (f as { size?: unknown } | null)?.size;
      if (typeof size === "number") n += size;
    }
  }
  return n;
}

/** The record field for the mark of neighbors/internal/made-by-machine.ts. It
 *  says whose the file is now, so a version does not bring it back: a file whose
 *  user restored a version is the user's. */
export const MADE_BY_MACHINE = "madeByMachine";

// Default per-record budget for total version bytes — keeps a heavy
// Paint session from drifting IDB upward unbounded.
export const DEFAULT_BYTE_BUDGET = 20 * 1024 * 1024;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// A record quiet this long has finished its burst: the next write captures
// the state it left. Five minutes: long enough that an autosave every few
// seconds, a pause to think, or a script's loop all stay one burst; short
// enough that coming back to a document after a coffee leaves a point to
// return to. (Editors autosave after 0.5–2 s of idle — Text, Page, Brush —
// so anything under a minute would still split ordinary typing.)
export const QUIET_MS = 5 * 60 * 1000;

// A burst that never goes quiet (sporadic edits all afternoon, each under
// QUIET_MS apart) still gets a version an hour — otherwise a document kept
// open all day would have no point between its open and its close.
export const MAX_BURST_MS = 60 * 60 * 1000;

// Why a version was captured. `burst` is the automatic kind (a new burst
// or a hand-over between sessions); the rest are explicit moments that
// always capture.
export type CaptureReason =
  | "burst"
  | "open"
  | "close"
  | "checkpoint"
  | "rename"
  | "restore"
  | "legacy";

// Explicit capture reasons — the moments that always keep a version.
export const EXPLICIT_REASONS: ReadonlySet<CaptureReason> = new Set([
  "open",
  "close",
  "checkpoint",
  "rename",
  "restore",
]);

// Per-record bookkeeping the capture decision reads. `rev` counts content
// changes; `capturedRev` is the rev whose state is already a version (so an
// explicit capture right after a burst capture does not copy it twice).
export interface RecordVersionState {
  recordId: string;
  rev: number;
  capturedRev: number;
  capturedVid: number | null;
  /** The session whose write produced the live state (null: unknown —
   *  a record from before sessions, or one no session has written). */
  lastSid: string | null;
  /** Whether the live state is the user's own doing in Yore: a document
   *  window's save, or an older version put back. */
  lastOwn?: boolean;
  /** When what others last wrote to the file was written: whoever read it before
   *  has not seen that, also when a window has saved over it since. */
  othersAt?: number;
  lastWriteAt: number;
  /** When the current burst's first write landed. */
  burstStart: number;
}

export function freshVersionState(recordId: string, modifiedAt = 0): RecordVersionState {
  return {
    recordId,
    rev: 0,
    capturedRev: -1,
    capturedVid: null,
    lastSid: null,
    lastWriteAt: modifiedAt,
    burstStart: modifiedAt,
  };
}

/** Whether others have written to the file since a window read it, when it was
 *  from `readAt`. */
export function othersWroteSince(state: RecordVersionState, readAt: number): boolean {
  return (state.lastOwn ? (state.othersAt ?? 0) : state.lastWriteAt) > readAt;
}

export interface CaptureInput {
  state: RecordVersionState;
  /** The session writing now. */
  sid: string;
  /** When the prior state was written (record.modifiedAt). */
  priorModifiedAt: number;
  now: number;
  /** An explicit moment (restore): capture whatever the burst says. */
  force?: boolean;
}

// Whether a content-changing write should first capture the prior state.
// Returns false when that state is already a version.
export function shouldCapturePrior(input: CaptureInput): boolean {
  const { state, sid, priorModifiedAt, now, force } = input;
  if (state.capturedRev === state.rev) return false;
  if (force) return true;
  if (state.lastSid !== sid) return true;
  if (now - Math.max(priorModifiedAt, state.lastWriteAt) >= QUIET_MS) return true;
  if (now - state.burstStart >= MAX_BURST_MS) return true;
  return false;
}

// Whether a write continues the prior burst (for burstStart bookkeeping):
// same writer, not quiet, not over-long.
export function continuesBurst(input: CaptureInput): boolean {
  const { state, sid, priorModifiedAt, now } = input;
  if (state.lastSid !== sid) return false;
  if (now - Math.max(priorModifiedAt, state.lastWriteAt) >= QUIET_MS) return false;
  return now - state.burstStart < MAX_BURST_MS;
}

// ── Sessions ─────────────────────────────────────────────────────────
// A session is one app (one window, or one script/source) working on one
// file, from open to close. Several may overlap on the same file.

/** Who took part in a session (a YoreLink collaborator, or this user). */
export interface SessionParticipantRow {
  name: string;
  pubkey?: string | null;
}

export type SessionEndReason = "close" | "quiet" | "crash";

export interface SessionRow {
  sid: string;
  recordId: string;
  /** The app id (or script source) that worked on the file. */
  app: string;
  /** Explicit (opened by a document window or `beginSession`) or implicit
   *  (writes with no open session: a script, Filer, a Neighbor's sync). */
  implicit: boolean;
  /** The page (browser tab) that opened it — a session whose tab is gone
   *  was ended by a crash or reload. */
  tab?: string;
  startedAt: number;
  endedAt: number | null;
  endReason?: SessionEndReason;
  lastWriteAt: number | null;
  /** Content-changing writes made by this session. */
  writes: number;
  /** The file's state when it opened / closed (a version id). */
  openVid: number | null;
  closeVid: number | null;
  participants: SessionParticipantRow[];
}

// An implicit session ends after the same quiet that ends a burst.
export const IMPLICIT_IDLE_MS = QUIET_MS;

// How long a closed document session's open/close states are shielded from
// thinning ("revert to the start of this session" for the last month of
// work). Older sessions fall back to ordinary retention; a name is the
// durable way to keep a state forever.
export const SESSION_PROTECT_MS = 30 * DAY;

// The version ids retention must not thin: the open/close states of
// explicit sessions still open or closed within SESSION_PROTECT_MS.
// (An implicit session's boundaries are ordinary burst captures.)
export function protectedBoundaryVids(sessions: readonly SessionRow[], now: number): Set<number> {
  const out = new Set<number>();
  for (const s of sessions) {
    if (s.implicit) continue;
    if (s.endedAt !== null && now - s.endedAt > SESSION_PROTECT_MS) continue;
    if (s.openVid != null) out.add(s.openVid);
    if (s.closeVid != null) out.add(s.closeVid);
  }
  return out;
}

// Ended sessions nothing refers to any more — their boundary versions and
// every version they produced were pruned — are dropped too, so a file a
// script rewrites every few minutes for a year does not pile up sessions.
export function sessionsToForget(
  sessions: readonly SessionRow[],
  versions: readonly { vid: number; session?: string | null }[],
  now: number,
): string[] {
  const vids = new Set(versions.map((v) => v.vid));
  const producers = new Set(versions.map((v) => v.session).filter(Boolean));
  return sessions
    .filter(
      (s) =>
        s.endedAt !== null &&
        now - s.endedAt > IMPLICIT_IDLE_MS &&
        !producers.has(s.sid) &&
        !(s.openVid != null && vids.has(s.openVid)) &&
        !(s.closeVid != null && vids.has(s.closeVid)),
    )
    .map((s) => s.sid);
}

export function implicitSessionLive(s: SessionRow, now: number): boolean {
  if (!s.implicit || s.endedAt !== null) return false;
  const last = s.lastWriteAt ?? s.startedAt;
  return now - last < IMPLICIT_IDLE_MS;
}

// When a session nobody closed ended: its last write (or its start, if it
// never wrote). Used for crashed tabs and quiet implicit sessions.
export function orphanEndTime(s: SessionRow): number {
  return s.lastWriteAt ?? s.startedAt;
}

// Which unended sessions to close at a sweep: explicit ones whose tab is
// gone (the tab crashed or reloaded before closing), implicit ones gone
// quiet. `aliveTabs` null means liveness is unknown (no Web Locks) — then
// only this tab's own sessions are known live, so leave explicit ones be.
export function sessionsToSweep(
  sessions: readonly SessionRow[],
  now: number,
  aliveTabs: ReadonlySet<string> | null,
): Array<{ sid: string; endedAt: number; endReason: SessionEndReason }> {
  const out: Array<{ sid: string; endedAt: number; endReason: SessionEndReason }> = [];
  for (const s of sessions) {
    if (s.endedAt !== null) continue;
    if (s.implicit) {
      if (!implicitSessionLive(s, now))
        out.push({ sid: s.sid, endedAt: orphanEndTime(s), endReason: "quiet" });
    } else if (aliveTabs && (!s.tab || !aliveTabs.has(s.tab))) {
      out.push({ sid: s.sid, endedAt: orphanEndTime(s), endReason: "crash" });
    }
  }
  return out;
}

// Time-bucketed retention (Time Machine style): keep every version from
// the last hour, one per hour-bucket for the last day, one per
// day-bucket beyond that. Within a bucket the *oldest* version is kept
// (stable — the keeper never changes as newer versions join the bucket).
// The newest version overall is always kept, and where that one is no
// earlier state of the file, or may not stay, the one before it too. After
// bucketing, the oldest survivors are dropped while the per-record byte
// budget is exceeded (never those).
//
// Two classes step outside the buckets:
//   - NAMED versions (a label) are never pruned and do not count toward
//     the byte budget — deleting one is always explicit.
//   - PROTECTED versions (a session's open/close state, so "revert to the
//     start of this session" keeps working) survive thinning; under budget
//     pressure they go only after every unprotected survivor.
//
// One stored version snapshot's retention metadata.
export interface PruneRow {
  vid: number;
  ts: number;
  size?: number;
  label?: string | null;
  /** The session that produced it (for session bookkeeping; retention
   *  ignores it). */
  session?: string | null;
  /** A packed version's chunks (version-pack.ts): the budget counts the
   *  unique stored bytes they add, not `size`. */
  parts?: readonly ChunkRef[];
  /** Captured but not yet packed: its real cost is unknown until the packer
   *  chunks it, so the budget skips it (the packer prunes again after). */
  pending?: boolean;
  /** A clone that is just what the file holds now: it takes nothing. */
  live?: boolean;
}

// `versions` is [{ vid, ts, size, label? }] in any order; returns the vids
// to delete. Pure — `nowTs` is injected so tests control the clock.
export function pruneVersions(
  versions: PruneRow[] | null | undefined,
  nowTs: number,
  {
    byteBudget = DEFAULT_BYTE_BUDGET,
    protectedVids = new Set<number>(),
  }: { byteBudget?: number; protectedVids?: ReadonlySet<number> } = {},
) {
  if (!versions || versions.length === 0) return [];
  // Oldest first; vid (autoIncrement) breaks same-ts ties in insert order.
  const sorted = versions.slice().sort((a, b) => a.ts - b.ts || a.vid - b.vid);
  const named = (v: PruneRow) => !!v.label;
  const keep = new Set<number>();
  const seenBuckets = new Set<string>();
  for (const v of sorted) {
    if (named(v) || protectedVids.has(v.vid)) {
      keep.add(v.vid);
      continue;
    }
    const age = nowTs - v.ts;
    if (age < HOUR) {
      keep.add(v.vid);
      continue;
    }
    const bucket =
      age < DAY ? "h" + String(Math.floor(v.ts / HOUR)) : "d" + String(Math.floor(v.ts / DAY));
    if (!seenBuckets.has(bucket)) {
      seenBuckets.add(bucket);
      keep.add(v.vid);
    }
  }
  const spared = new Set<number>();
  for (const v of [...sorted].reverse()) {
    spared.add(v.vid);
    keep.add(v.vid);
    if (!v.live && !v.pending) break;
  }
  // Byte budget: shed the oldest kept unnamed versions until under budget —
  // unprotected ones first, then protected ones. Named versions neither
  // count nor go, and neither do the chunks they hold (dropping another
  // version never frees those). Packed versions count the unique stored
  // bytes of their chunks; a chunk shared by several versions is paid for
  // once, and freed only when the last of them goes.
  const pinned = new Set<string>();
  for (const v of sorted) if (named(v)) for (const c of v.parts ?? []) pinned.add(c.hash);
  const kept = sorted.filter((v) => keep.has(v.vid) && !named(v) && !v.pending);
  const refs = new Map<string, { n: number; bytes: number }>();
  let total = 0;
  for (const v of kept) {
    if (!v.parts) {
      total += v.size || 0;
      continue;
    }
    for (const c of v.parts) {
      if (pinned.has(c.hash)) continue;
      const r = refs.get(c.hash);
      if (r) r.n++;
      else {
        refs.set(c.hash, { n: 1, bytes: c.bytes });
        total += c.bytes;
      }
    }
  }
  const order = [
    ...kept.filter((v) => !protectedVids.has(v.vid)),
    ...kept.filter((v) => protectedVids.has(v.vid)),
  ];
  for (const v of order) {
    if (total <= byteBudget) break;
    if (spared.has(v.vid)) continue;
    keep.delete(v.vid);
    if (!v.parts) {
      total -= v.size || 0;
      continue;
    }
    for (const c of v.parts) {
      const r = refs.get(c.hash);
      if (!r) continue;
      if (--r.n === 0) {
        total -= r.bytes;
        refs.delete(c.hash);
      }
    }
  }
  return sorted.filter((v) => !keep.has(v.vid)).map((v) => v.vid);
}
