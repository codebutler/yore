// Bootstrap folder-sync with the network state machine.

import { getState, networkState } from "../../yorenet.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import { listShares, inviteUrlFor, readOnlyInviteUrlFor, shareRoleOf } from "./store.ts";
import {
  createShare,
  joinShareFromDevice,
  setShareOfflineRelay,
  setSharePaused,
} from "./shares.ts";
import { agreeToList, answerStop, startAllSessions, stopAllSessions } from "./engine.ts";
import { startDeviceRoster, stopDeviceRoster } from "./device-roster.ts";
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

/** Tells the desktop's list of services (Task Manager) that this one began or
 *  ended, where there is a desktop. */
let servicesChanged = () => {};

/** Runs folder sync as a service of the desktop. */
export async function start(): Promise<void> {
  if (booted) return;
  registerService("folder-sync", {
    label: "Folder Sync",
    isActive,
    quit: async () => {
      await Promise.all([stopAllSessions(), stopDeviceRoster()]);
      status.setEnabled(false);
      status.setShares([]);
      notifyServicesChanged();
    },
  });
  servicesChanged = notifyServicesChanged;
  await startSync();
}

/** The same with no desktop around it: a service of the computer's own. */
export async function startSync(): Promise<void> {
  if (booted) return;
  booted = true;
  _unbindActions = status.registerSyncServiceActions({
    async createShare(opts) {
      const rec = await createShare(opts);
      return { inviteUrl: inviteUrlFor(rec) };
    },
    setSharePaused,
    setShareOfflineRelay,
    answerStop,
    agreeToList,
    async joinFromDevice(deviceId, roomId, localRoot) {
      await joinShareFromDevice(deviceId, roomId, localRoot ? { localRoot } : {});
    },
  });

  _unsubNetwork = networkState.on((next: string, prev: string | undefined) => {
    if (prev === undefined) return;
    if (next === "online" && prev !== "online") {
      Promise.all([
        startAllSessions(),
        startDeviceRoster().catch((e: unknown) => {
          console.warn("[folder-sync] device roster start failed:", e);
        }),
      ])
        .then(() => refreshEnabled())
        .catch((e: unknown) => {
          console.warn("[folder-sync] start sessions failed:", e);
        })
        .finally(() => {
          servicesChanged();
        });
    }
    if (prev === "online" && next !== "online") {
      Promise.all([stopAllSessions(), stopDeviceRoster()])
        .then(() => refreshEnabled())
        .catch(() => {})
        .finally(() => {
          servicesChanged();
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
      readOnlyInviteUrl: readOnlyInviteUrlFor(s),
      role: shareRoleOf(s),
      peers: [],
      lastSyncAt: s.lastSyncAt,
      paused: !!s.paused,
      offlineRelay: !!s.offlineRelay,
      ignoreRuleCount: 0,
    })),
  );

  if (getState() === "online") {
    await startDeviceRoster().catch((e: unknown) => {
      console.warn("[folder-sync] device roster start failed:", e);
    });
    if (shares.length) {
      await startAllSessions();
      servicesChanged();
    }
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
  servicesChanged = () => {};
  await Promise.all([stopAllSessions(), stopDeviceRoster()]);
}
