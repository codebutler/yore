// Per-path sync state for TypeScript views that badge files as they sync
// (Wrench's New Project list): read it, and hear each change. A script reads
// the same state through Sync.pathState.

export { getSyncStatus, subscribeSyncStatus } from "./internal/status.ts";
export type { PathSyncState } from "./internal/status.ts";
