// Bootstrap folder-sync with the network state machine.

import { getState, networkState } from "../../yorenet.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import { listShares, inviteUrlFor } from "./store.ts";
import { createShare, setSharePaused } from "./shares.ts";
import { startAllSessions, stopAllSessions } from "./engine.ts";
import * as status from "./status.ts";

async function refreshEnabled(): Promise<void> {
  const shares = await listShares();
  status.setEnabled(shares.length > 0);
}

let booted = false;
let _unsubNetwork: (() => unknown) | null = null;
let _unbindActions: (() => void) | null = null;

function isActive() {
  return status.getSnapshot().enabled && getState() === "online";
}

export async function start(): Promise<void> {
  if (booted) return;
  booted = true;
  _unbindActions = status.registerSyncServiceActions({
    async createShare(opts) {
      const rec = await createShare(opts);
      return { inviteUrl: inviteUrlFor(rec) };
    },
    setSharePaused,
  });

  registerService("folder-sync", {
    label: "Folder Sync",
    isActive,
    quit: async () => {
      await stopAllSessions();
      status.setEnabled(false);
      status.setShares([]);
      notifyServicesChanged();
    },
  });

  _unsubNetwork = networkState.on((next: string, prev: string | undefined) => {
    if (prev === undefined) return;
    if (next === "online" && prev !== "online") {
      startAllSessions()
        .then(() => refreshEnabled())
        .catch((e: unknown) => {
          console.warn("[folder-sync] start sessions failed:", e);
        })
        .finally(() => {
          notifyServicesChanged();
        });
    }
    if (prev === "online" && next !== "online") {
      stopAllSessions()
        .then(() => refreshEnabled())
        .catch(() => {})
        .finally(() => {
          notifyServicesChanged();
        });
    }
  });

  // Show tray if shares exist even while offline.
  const shares = await listShares();
  status.setEnabled(shares.length > 0);
  status.setShares(
    shares.map((s) => ({
      id: s.id,
      name: s.name,
      localRoot: s.localRoot,
      inviteUrl: inviteUrlFor(s),
      peers: [],
      lastSyncAt: s.lastSyncAt,
      paused: !!s.paused,
    })),
  );

  if (getState() === "online" && shares.length) {
    await startAllSessions();
    notifyServicesChanged();
  }
}

/** Undoes start() when the desktop session ends: sessions closed, the tray
 *  icon removed, and the next session starts it again. */
export async function stop(): Promise<void> {
  if (!booted) return;
  booted = false;
  _unbindActions?.();
  _unbindActions = null;
  _unsubNetwork?.();
  _unsubNetwork = null;
  status.setEnabled(false);
  status.setShares([]);
  await stopAllSessions();
}
