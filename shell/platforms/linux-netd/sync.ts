// The synced folders, kept in step whatever apps run: `yore-netd` watches
// them, and the others see and steer it over the session bus.
import { dirname } from "node:path";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import { startSync, stop } from "../../../sdk/system/sync/internal/bootstrap.ts";
import {
  clearConflicts,
  getSnapshot,
  statusProp,
  type PathSyncState,
} from "../../../sdk/system/sync/internal/status.ts";
import * as sync from "../../../sdk/system/sync.ts";
import { SYNC_SERVICE, type SyncServiceState } from "../linux-app/sync-service.ts";

function str(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected a text");
  return value;
}

/** A folder of this computer the caller names; none lets sync choose one. */
function inFolder(options: unknown): { localRoot?: string } {
  const { localRoot } = (options ?? {}) as { localRoot?: unknown };
  return localRoot === undefined ? {} : { localRoot: str(localRoot) };
}

/** How the files right in `folder` stand. */
export function statesIn(
  folder: string,
  states: Readonly<Record<string, PathSyncState>>,
): Record<string, PathSyncState> {
  return Object.fromEntries(Object.entries(states).filter(([path]) => dirname(path) === folder));
}

const calls = {
  shares: () => sync.shares(),
  devices: () => sync.devices(),
  createShare: (name: unknown, options: unknown) => sync.createShare(str(name), inFolder(options)),
  joinShare: (invite: unknown, options: unknown) => sync.joinShare(str(invite), inFolder(options)),
  joinFromDevice: (device: unknown, room: unknown, options: unknown) =>
    sync.joinFromDevice(str(device), str(room), inFolder(options)),
  invite: (id: unknown, readOnly: unknown) => sync.invite(str(id), { readOnly: readOnly === true }),
  leaveShare: (id: unknown) => sync.leaveShare(str(id)),
  setSharePaused: (id: unknown, paused: unknown) => sync.setSharePaused(str(id), paused === true),
  setShareOfflineRelay: (id: unknown, on: unknown) =>
    sync.setShareOfflineRelay(str(id), on === true),
  answer: (id: unknown, question: unknown, answer: unknown) =>
    sync.answer(str(id), str(question), str(answer)),
  moveShare: (id: unknown, folder: unknown) => sync.moveShare(str(id), str(folder)),
  clearConflicts: () => {
    clearConflicts();
  },
  states: (folder: unknown) => statesIn(str(folder), getSnapshot().pathStates),
};

/** What `SyncServiceState` is asked for by name. */
export type SyncCalls = typeof calls;

export function startSyncService(bus: DBusConnection): () => Promise<void> {
  const served = serveOnBus(bus, SYNC_SERVICE, {
    read: (): SyncServiceState => {
      const { enabled, transfers, shares, conflicts, devices } = getSnapshot();
      return { enabled, transfers, shares, conflicts, devices };
    },
    calls,
  });
  const quiet = statusProp.on(() => {
    served.changed();
  });
  // It looks at every folder first, which may take a while.
  startSync().catch((error: unknown) => {
    console.warn("[yore-netd] folders are not synced:", error);
  });
  return async () => {
    quiet();
    served.stop();
    await stop();
  };
}
