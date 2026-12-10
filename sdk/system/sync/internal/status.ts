import { propertyAt } from "../../../std/record.ts";
// Reactive sync status for Filer overlays + tray. No network I/O.

import { property as busProperty } from "../../bus.ts";

export type PathSyncState = "idle" | "syncing-up" | "syncing-down";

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
}

export interface ShareStatusView {
  id: string;
  name: string;
  localRoot: string;
  inviteUrl: string;
  peers: SharePeerView[];
  lastSyncAt: number | null;
  paused: boolean;
}

export interface ConflictRow {
  shareId: string;
  path: string;
  absPath: string;
  at: number;
  peerHostname: string;
}

interface Snapshot {
  enabled: boolean;
  transfers: TransferRow[];
  shares: ShareStatusView[];
  conflicts: ConflictRow[];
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
    pathStates: {},
  };
}

let snap: Snapshot = emptySnapshot();
const pathSubs = new Set<(path: string, state: PathSyncState) => void>();

function publish() {
  statusProp.set({ ...snap, pathStates: { ...snap.pathStates } });
}

export function getSnapshot(): Snapshot {
  return snap;
}

export function getSyncStatus(absPath: string): PathSyncState {
  return propertyAt(snap.pathStates, absPath) || "idle";
}

export function subscribeSyncStatus(cb: (path: string, state: PathSyncState) => void): () => void {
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

export function setTransfers(transfers: TransferRow[]) {
  const pathStates: Record<string, PathSyncState> = {};
  for (const t of transfers) {
    if (t.status === "done" || t.status === "error" || t.status === "cancelled") continue;
    pathStates[t.absPath] = t.direction === "upload" ? "syncing-up" : "syncing-down";
  }
  const prev = snap.pathStates;
  snap = { ...snap, transfers, pathStates };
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

export function addConflict(row: ConflictRow) {
  const conflicts = [row, ...snap.conflicts.filter((c) => c.absPath !== row.absPath)].slice(0, 50);
  snap = { ...snap, conflicts };
  publish();
}

export function clearConflicts() {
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
