import { propertyAt } from "../../../std/record.ts";
// Reactive sync status for Filer overlays + tray + device roster. No network I/O.

import { property as busProperty } from "../../bus.ts";
import type { ProblemReason, StopReason } from "./disk.ts";
import type { ShareRole } from "./protocol.ts";
import { syncWorkerTransport } from "./transport.ts";

export type PathSyncState = "idle" | "synced" | "syncing-up" | "syncing-down";

export interface TransferRow {
  id: string;
  shareId: string;
  path: string;
  absPath: string;
  direction: "upload" | "download";
  peerId: string;
  peerName: string;
  bytesDone: number;
  bytesTotal: number;
  status: string;
}

export interface SharePeerView {
  pubkey: string;
  hostname: string;
  online: boolean;
  peerId?: string;
  role?: ShareRole;
  deviceId?: string;
  sameAccount?: boolean;
}

/** A share that waits for the user before it goes on. */
export interface ShareStop {
  /** Which question this is: an answer is one to this and no other. */
  question: number;
  why: StopReason;
  /** How many of its files are not there (or were deleted elsewhere). */
  files: number;
  /** How many of its folders are not there, of another folder in its place. */
  folders?: number;
  /** How many files it had. */
  known: number;
  /** The computer that deleted them; absent: they are missing here. */
  from?: string;
  /** How many more went to the Trash before it was asked. */
  trashed?: number;
}

/** What the user says to a stop: "delete" the files on the other computers
 *  too, "keep" them (what is not here comes back), or look "again". */
export type StopAnswer = "delete" | "keep" | "again";

export interface ShareProblem {
  path: string;
  why: ProblemReason;
}

export interface ShareStatusView {
  id: string;
  name: string;
  localRoot: string;
  inviteUrl: string;
  readOnlyInviteUrl?: string;
  role?: ShareRole;
  peers: SharePeerView[];
  /** Who is there and not synced with, because it did not prove who it is. */
  unproven?: { hostname: string; why: string }[];
  lastSyncAt: number | null;
  paused: boolean;
  offlineRelay?: boolean;
  ignoreRuleCount?: number;
  stopped?: ShareStop;
  /** Rules that kept files back here, and that the list of the others lacks
   *  (or exceptions it adds): they hold until the user agrees. */
  letOut?: string[];
  /** Files that are not in step, and why. */
  problems?: ShareProblem[];
}

export interface ConflictRow {
  shareId: string;
  path: string;
  absPath: string;
  at: number;
  peerHostname: string;
}

export interface AccountDeviceShareView {
  roomId: string;
  name: string;
  role: ShareRole;
  joined: boolean;
}

export interface AccountDeviceView {
  deviceId: string;
  hostname: string;
  online: boolean;
  lastSeen: number;
  shares: AccountDeviceShareView[];
  /** Why nothing can be synced from it; absent when it can. */
  unproven?: string;
}

export interface Snapshot {
  enabled: boolean;
  transfers: TransferRow[];
  shares: ShareStatusView[];
  conflicts: ConflictRow[];
  devices: AccountDeviceView[];
  pathStates: Record<string, PathSyncState>;
}

const TOPIC = "yore.folder-sync.status";
export const statusProp = busProperty(TOPIC, emptySnapshot());

function emptySnapshot(): Snapshot {
  return {
    enabled: false,
    transfers: [],
    shares: [],
    conflicts: [],
    devices: [],
    pathStates: {},
  };
}

let snap: Snapshot = emptySnapshot();
const pathSubs = new Set<(path: string, state: PathSyncState) => void>();
const syncedPathsByShare = new Map<string, Set<string>>();
let transferPathStates: Record<string, "syncing-up" | "syncing-down"> = {};

function publish() {
  statusProp.set({ ...snap, pathStates: { ...snap.pathStates } });
}

function rebuildAndNotifyPathStates(nextTransfers?: TransferRow[]) {
  const pathStates: Record<string, PathSyncState> = {};
  for (const paths of syncedPathsByShare.values()) {
    for (const p of paths) {
      pathStates[p] = "synced";
    }
  }
  for (const [p, st] of Object.entries(transferPathStates)) {
    pathStates[p] = st;
  }
  const prev = snap.pathStates;
  snap = {
    ...snap,
    ...(nextTransfers !== undefined ? { transfers: nextTransfers } : {}),
    pathStates,
  };
  publish();
  const paths = new Set([...Object.keys(prev), ...Object.keys(pathStates)]);
  for (const p of paths) {
    const a = propertyAt(prev, p) || "idle";
    const b = propertyAt(pathStates, p) || "idle";
    if (a !== b) {
      for (const cb of pathSubs) {
        try {
          cb(p, b);
        } catch (e) {
          console.warn("[folder-sync/status] sub", e);
        }
      }
    }
  }
}

export function getSnapshot(): Snapshot {
  return snap;
}

export function getSyncStatus(absPath: string): PathSyncState {
  const remote = syncWorkerTransport();
  if (remote) return remote.pathState(absPath);
  return propertyAt(snap.pathStates, absPath) || "idle";
}

export function subscribeSyncStatus(cb: (path: string, state: PathSyncState) => void): () => void {
  if (syncWorkerTransport()) {
    let prev: Record<string, PathSyncState> = { ...statusProp.get().pathStates };
    const off = statusProp.on((nextSnap, prevSnap) => {
      if (prevSnap === undefined) return;
      const next: Record<string, PathSyncState> = nextSnap.pathStates;
      const paths = new Set([...Object.keys(prev), ...Object.keys(next)]);
      for (const p of paths) {
        const a: PathSyncState = propertyAt(prev, p) || "idle";
        const b: PathSyncState = propertyAt(next, p) || "idle";
        if (a !== b) {
          try {
            cb(p, b);
          } catch (e) {
            console.warn("[folder-sync/status] sub", e);
          }
        }
      }
      prev = { ...next };
    });
    return () => {
      off();
    };
  }
  pathSubs.add(cb);
  return () => pathSubs.delete(cb);
}

/** Internal diagnostic for collection lifecycle tests. */
export function syncStatusSubscriberCount(): number {
  return pathSubs.size;
}

export function setEnabled(enabled: boolean) {
  if (snap.enabled === enabled) return;
  snap = { ...snap, enabled };
  publish();
}

export function setShares(shares: ShareStatusView[]) {
  snap = { ...snap, shares };
  publish();
}

export function setAccountDevices(devices: AccountDeviceView[]) {
  snap = { ...snap, devices };
  publish();
}

export function setSyncedPaths(shareId: string, absPaths: Iterable<string>) {
  const next = new Set<string>();
  for (const p of absPaths) {
    if (p) next.add(p);
  }
  if (next.size === 0) {
    if (!syncedPathsByShare.has(shareId)) return;
    syncedPathsByShare.delete(shareId);
  } else {
    syncedPathsByShare.set(shareId, next);
  }
  rebuildAndNotifyPathStates();
}

export function clearSyncedPaths(shareId?: string) {
  if (shareId === undefined) {
    if (syncedPathsByShare.size === 0) return;
    syncedPathsByShare.clear();
  } else {
    if (!syncedPathsByShare.delete(shareId)) return;
  }
  rebuildAndNotifyPathStates();
}

export function setTransfers(transfers: TransferRow[]) {
  const nextTransferStates: Record<string, "syncing-up" | "syncing-down"> = {};
  for (const t of transfers) {
    if (t.status === "done" || t.status === "error" || t.status === "cancelled") continue;
    nextTransferStates[t.absPath] = t.direction === "upload" ? "syncing-up" : "syncing-down";
  }
  transferPathStates = nextTransferStates;
  rebuildAndNotifyPathStates(transfers);
}

export function addConflict(row: ConflictRow) {
  const conflicts = [row, ...snap.conflicts.filter((c) => c.absPath !== row.absPath)].slice(0, 50);
  snap = { ...snap, conflicts };
  publish();
}

export function clearConflicts() {
  if (serviceActions?.clearConflicts) {
    void serviceActions.clearConflicts();
    return;
  }
  snap = { ...snap, conflicts: [] };
  publish();
}

/**
 * Runtime action seam bound by `bootstrap.ts` when Folder Sync is active.
 * Chrome (`shell/file-manager/icon-menu.ts`, `shell/tray/sync-status.ts`) calls
 * through this seam so minimal slices without YoreNet/Trystero never pull the
 * network stack into their module graph.
 */
export interface SyncServiceActions {
  createShare(opts: { name: string; localRoot?: string }): Promise<{ inviteUrl: string }>;
  setSharePaused(shareId: string, paused: boolean): Promise<void>;
  setShareOfflineRelay?(shareId: string, enabled: boolean): Promise<void>;
  joinFromDevice?(deviceId: string, roomId: string, localRoot?: string): Promise<void>;
  /** Where the list is kept by another program. */
  clearConflicts?(): Promise<void>;
  answerStop?(shareId: string, question: number, answer: StopAnswer): Promise<void>;
  agreeToList?(shareId: string, letOut: readonly string[]): Promise<void>;
}

let serviceActions: SyncServiceActions | null = null;

export function registerSyncServiceActions(actions: SyncServiceActions): () => void {
  serviceActions = actions;
  return () => {
    if (serviceActions === actions) serviceActions = null;
  };
}

export function hasSyncServiceActions(): boolean {
  return serviceActions !== null;
}

export async function createSyncShare(opts: {
  name: string;
  localRoot?: string;
}): Promise<{ inviteUrl: string }> {
  if (!serviceActions) throw new Error("Folder Sync service is unavailable.");
  return serviceActions.createShare(opts);
}

export async function setSyncSharePaused(shareId: string, paused: boolean): Promise<void> {
  if (!serviceActions) throw new Error("Folder Sync service is unavailable.");
  await serviceActions.setSharePaused(shareId, paused);
}

export async function setSyncShareOfflineRelay(shareId: string, enabled: boolean): Promise<void> {
  if (!serviceActions?.setShareOfflineRelay) {
    throw new Error("Folder Sync offline relay action is unavailable.");
  }
  await serviceActions.setShareOfflineRelay(shareId, enabled);
}

export async function joinSyncShareFromDevice(
  deviceId: string,
  roomId: string,
  localRoot?: string,
): Promise<void> {
  if (!serviceActions?.joinFromDevice) {
    throw new Error("Folder Sync device pairing action is unavailable.");
  }
  await serviceActions.joinFromDevice(deviceId, roomId, localRoot);
}

/** Answers a share that stopped (`ShareStatusView.stopped`). */
export async function answerSyncShareStop(
  shareId: string,
  question: number,
  answer: StopAnswer,
): Promise<void> {
  if (!serviceActions?.answerStop) throw new Error("Folder Sync service is unavailable.");
  await serviceActions.answerStop(shareId, question, answer);
}

/** Lets files go out that only the user's own list kept back, by the rules the
 *  user was shown (`ShareStatusView.letOut`). */
export async function agreeToSyncList(shareId: string, letOut: readonly string[]): Promise<void> {
  if (!serviceActions?.agreeToList) throw new Error("Folder Sync service is unavailable.");
  await serviceActions.agreeToList(shareId, letOut);
}
