// POSIX advisory byte-range lock table for 9P2000.L Tlock / Tgetlock (#2562).
//
// Pure, headless, per-inode advisory locking supporting both fcntl(F_SETLK /
// F_GETLK) byte-range locks and whole-file flock(2) semantics (start=0,
// length=0). In POSIX / 9P2000.L, length === 0 means "from start to EOF
// (infinity)". Locks are keyed by canonical inode id so hard links share one
// lock table.

import { P9_LOCK_STATUS, P9_LOCK_TYPE } from "./ninep-protocol.ts";

export interface PosixLockRequest {
  readonly locktype: number;
  readonly start: number;
  /** 0 means "to EOF" (infinity). */
  readonly length: number;
  readonly procId: number;
  readonly clientId: string;
}

export interface PosixLockRange {
  readonly locktype: typeof P9_LOCK_TYPE.RDLCK | typeof P9_LOCK_TYPE.WRLCK;
  readonly start: number;
  /** Exclusive end offset, or Number.POSITIVE_INFINITY when length === 0. */
  readonly end: number;
  readonly procId: number;
  readonly clientId: string;
}

export interface PosixGetLockResult {
  readonly locktype: number;
  readonly start: number;
  readonly length: number;
  readonly procId: number;
  readonly clientId: string;
}

export interface PosixLockTable {
  /** Apply RDLCK, WRLCK, or UNLCK for (clientId, procId) on `inodeId`. */
  lock(inodeId: string, req: PosixLockRequest): number;
  /** Query for a conflicting lock held by another owner on `inodeId`. */
  getlock(inodeId: string, req: PosixLockRequest): PosixGetLockResult;
  /** Release every lock held by `(clientId, procId)` on `inodeId` (or all inodes). */
  releaseOwner(clientId: string, procId: number, inodeId?: string): void;
  /** Remove all locks for a destroyed inode. */
  releaseInode(inodeId: string): void;
  /** Inspect current active lock ranges for an inode (sorted by start). */
  locksForInode(inodeId: string): readonly PosixLockRange[];
}

function rangeEnd(start: number, length: number): number {
  return length === 0 ? Number.POSITIVE_INFINITY : start + length;
}

function rangeLength(start: number, end: number): number {
  return Number.isFinite(end) ? Math.max(0, end - start) : 0;
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function sameOwner(
  a: { readonly clientId: string; readonly procId: number },
  b: { readonly clientId: string; readonly procId: number },
): boolean {
  return a.clientId === b.clientId && a.procId === b.procId;
}

function conflicts(existingType: number, requestedType: number): boolean {
  return existingType === P9_LOCK_TYPE.WRLCK || requestedType === P9_LOCK_TYPE.WRLCK;
}

export function createPosixLockTable(): PosixLockTable {
  const byInode = new Map<string, PosixLockRange[]>();

  function findConflict(
    locks: readonly PosixLockRange[],
    req: PosixLockRequest,
  ): PosixLockRange | null {
    const start = req.start;
    const end = rangeEnd(req.start, req.length);
    for (const existing of locks) {
      if (sameOwner(existing, req)) continue;
      if (!conflicts(existing.locktype, req.locktype)) continue;
      if (rangesOverlap(existing.start, existing.end, start, end)) return existing;
    }
    return null;
  }

  function normalizeOwnerLocks(locks: PosixLockRange[]): PosixLockRange[] {
    locks.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: PosixLockRange[] = [];
    for (const cur of locks) {
      const prev = merged.at(-1);
      if (prev && sameOwner(prev, cur) && prev.locktype === cur.locktype && cur.start <= prev.end) {
        merged[merged.length - 1] = {
          ...prev,
          end: Math.max(prev.end, cur.end),
        };
      } else {
        merged.push(cur);
      }
    }
    return merged;
  }

  return {
    lock(inodeId, req) {
      if (
        !Number.isFinite(req.start) ||
        req.start < 0 ||
        !Number.isFinite(req.length) ||
        req.length < 0
      ) {
        return P9_LOCK_STATUS.ERROR;
      }
      if (
        req.locktype !== P9_LOCK_TYPE.RDLCK &&
        req.locktype !== P9_LOCK_TYPE.WRLCK &&
        req.locktype !== P9_LOCK_TYPE.UNLCK
      ) {
        return P9_LOCK_STATUS.ERROR;
      }

      const start = req.start;
      const end = rangeEnd(req.start, req.length);
      const existing = byInode.get(inodeId) ?? [];

      if (req.locktype !== P9_LOCK_TYPE.UNLCK) {
        if (findConflict(existing, req)) return P9_LOCK_STATUS.BLOCKED;
      }

      // Remove or split any existing ranges owned by the same (clientId, procId)
      // that overlap [start, end).
      const next: PosixLockRange[] = [];
      for (const cur of existing) {
        if (!sameOwner(cur, req) || !rangesOverlap(cur.start, cur.end, start, end)) {
          next.push(cur);
          continue;
        }
        if (cur.start < start) {
          next.push({ ...cur, end: start });
        }
        if (cur.end > end) {
          next.push({ ...cur, start: end });
        }
      }

      if (req.locktype === P9_LOCK_TYPE.RDLCK || req.locktype === P9_LOCK_TYPE.WRLCK) {
        next.push({
          locktype: req.locktype,
          start,
          end,
          procId: req.procId,
          clientId: req.clientId,
        });
      }

      const normalized = normalizeOwnerLocks(next);
      if (normalized.length === 0) byInode.delete(inodeId);
      else byInode.set(inodeId, normalized);
      return P9_LOCK_STATUS.SUCCESS;
    },

    getlock(inodeId, req) {
      if (req.locktype === P9_LOCK_TYPE.UNLCK) {
        return {
          locktype: P9_LOCK_TYPE.UNLCK,
          start: req.start,
          length: req.length,
          procId: req.procId,
          clientId: req.clientId,
        };
      }
      const existing = byInode.get(inodeId) ?? [];
      const conflict = findConflict(existing, req);
      if (!conflict) {
        return {
          locktype: P9_LOCK_TYPE.UNLCK,
          start: req.start,
          length: req.length,
          procId: req.procId,
          clientId: req.clientId,
        };
      }
      return {
        locktype: conflict.locktype,
        start: conflict.start,
        length: rangeLength(conflict.start, conflict.end),
        procId: conflict.procId,
        clientId: conflict.clientId,
      };
    },

    releaseOwner(clientId, procId, inodeId) {
      const targets = inodeId !== undefined ? [inodeId] : [...byInode.keys()];
      for (const id of targets) {
        const list = byInode.get(id);
        if (!list) continue;
        const kept = list.filter(
          (entry) => !(entry.clientId === clientId && entry.procId === procId),
        );
        if (kept.length === 0) byInode.delete(id);
        else byInode.set(id, kept);
      }
    },

    releaseInode(inodeId) {
      byInode.delete(inodeId);
    },

    locksForInode(inodeId) {
      return byInode.get(inodeId)?.slice() ?? [];
    },
  };
}
