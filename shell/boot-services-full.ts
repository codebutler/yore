import type { DesktopBootService, DesktopBootServices } from "./boot-services.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { initInternetToast } from "./internet-toast.ts";
import { initAppleTalkTrigger } from "./appletalk-trigger.ts";
import { initSmbTrigger } from "./smb-trigger.ts";
import { installAwareness } from "./awareness.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import {
  onRemoteDesktopControlChange,
  remoteDesktopControlActive,
  remoteDesktopInputActive,
} from "../sdk/platform/desktop-remote-input.ts";
import type * as VirtualNetwork from "../sdk/system/vnet.ts";
import type { VnetConfig } from "../sdk/system/vnet/config.ts";
import type { WanPrefs } from "../sdk/system/vnet/wan/config.ts";
import type * as YoreNet from "../sdk/system/yorenet.ts";
import type * as RemoteDesktopHost from "../sdk/net/remote-desktop-host.ts";
import type * as WebRequestLog from "../sdk/system/web/request-log.ts";
import type * as RemoteDesktop from "../sdk/system/remote-desktop.ts";
import type { ClipboardSyncMode } from "../sdk/system/remote-desktop.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
} from "../sdk/system/apps/internal/worker/worker-service-handlers.ts";

let loadedVnet: typeof VirtualNetwork | null = null;
let loadedYorenet: typeof YoreNet | null = null;
let loadedRemoteDesktop: typeof RemoteDesktop | null = null;
let loadedRemoteDesktopHost: typeof RemoteDesktopHost | null = null;
let loadedWebLog: typeof WebRequestLog | null = null;

async function ensureVnet(): Promise<typeof VirtualNetwork> {
  if (!loadedVnet) loadedVnet = await import("../sdk/system/vnet.ts");
  return loadedVnet;
}

async function ensureYorenet(): Promise<typeof YoreNet> {
  if (!loadedYorenet) loadedYorenet = await import("../sdk/system/yorenet.ts");
  return loadedYorenet;
}

async function ensureRemoteDesktop(): Promise<typeof RemoteDesktop> {
  if (!loadedRemoteDesktop) loadedRemoteDesktop = await import("../sdk/system/remote-desktop.ts");
  return loadedRemoteDesktop;
}

async function ensureRemoteDesktopHost(): Promise<typeof RemoteDesktopHost> {
  if (!loadedRemoteDesktopHost)
    loadedRemoteDesktopHost = await import("../sdk/net/remote-desktop-host.ts");
  return loadedRemoteDesktopHost;
}

async function ensureWebLog(): Promise<typeof WebRequestLog> {
  if (!loadedWebLog) loadedWebLog = await import("../sdk/system/web/request-log.ts");
  return loadedWebLog;
}

function cloneableVnetStatus(status: ReturnType<typeof VirtualNetwork.getStatus>) {
  return {
    ...status,
    yore6: {
      enabled: status.yore6.enabled,
      activeConnections: status.yore6.activeConnections,
      bindings: status.yore6.bindings.map(({ appId, identity, port, protocol, dnsZone }) => ({
        appId,
        identity,
        port,
        protocol,
        ...(dnsZone !== undefined ? { dnsZone } : {}),
      })),
    },
  };
}

function readVnetSnapshot() {
  if (!loadedVnet) return undefined;
  return { config: loadedVnet.getConfig(), status: cloneableVnetStatus(loadedVnet.getStatus()) };
}

function readRemoteDesktopSnapshot() {
  return {
    availability: loadedRemoteDesktop ? loadedRemoteDesktop.remoteDesktopAvailability() : "offline",
    remoteControlActive: remoteDesktopControlActive(),
    sessions: loadedRemoteDesktopHost
      ? [...loadedRemoteDesktopHost.activeRemoteDesktopSessions()]
      : [],
  };
}

function readWebLogSnapshot() {
  return loadedWebLog
    ? { log: loadedWebLog.getLog(), stats: loadedWebLog.getStats() }
    : { log: [], stats: { total: 0, last: null, peerCount: 0 } };
}

function createWorkerDesktopServices(): DesktopBootService {
  return {
    afterShellMounted(own) {
      own(
        registerDesktopWorkerServiceHandlers({
          "packages.list": async () => {
            const { packages } = await import("../sdk/system/packages.ts");
            return packages();
          },
          "packages.install": async (id) => {
            const { install } = await import("../sdk/system/packages.ts");
            return install(id as string);
          },
          "packages.remove": async (id) => {
            const { remove } = await import("../sdk/system/packages.ts");
            return remove(id as string);
          },
          "packages.ensureDisc": async (id) => {
            const { ensureDisc } = await import("../sdk/system/packages.ts");
            return ensureDisc(id as string);
          },
          "packages.ensurePackage": async (id) => {
            const { ensurePackage } = await import("../sdk/system/packages.ts");
            return ensurePackage(id as string);
          },
          "packages.ensureApp": async (appId) => {
            const { ensureApp } = await import("../sdk/system/packages.ts");
            return ensureApp(appId as string);
          },
          "sync.shares": async () => {
            const { shares } = await import("../sdk/system/sync.ts");
            return shares();
          },
          "sync.createShare": async (name, opts) => {
            const { createShare } = await import("../sdk/system/sync.ts");
            return createShare(name as string, (opts as { localRoot?: string } | undefined) ?? {});
          },
          "sync.joinShare": async (inviteLink, opts) => {
            const { joinShare } = await import("../sdk/system/sync.ts");
            return joinShare(
              inviteLink as string,
              (opts as { localRoot?: string } | undefined) ?? {},
            );
          },
          "sync.invite": async (id, opts) => {
            const { invite } = await import("../sdk/system/sync.ts");
            return invite(id as string, (opts as { readOnly?: boolean } | undefined) ?? {});
          },
          "sync.leaveShare": async (id) => {
            const { leaveShare } = await import("../sdk/system/sync.ts");
            return leaveShare(id as string);
          },
          "sync.setSharePaused": async (id, paused) => {
            const { setSharePaused } = await import("../sdk/system/sync.ts");
            return setSharePaused(id as string, paused as boolean);
          },
          "sync.setShareOfflineRelay": async (id, enabled) => {
            const { setShareOfflineRelay } = await import("../sdk/system/sync.ts");
            return setShareOfflineRelay(id as string, enabled as boolean);
          },
          "sync.devices": async () => {
            const { devices } = await import("../sdk/system/sync.ts");
            return devices();
          },
          "sync.joinFromDevice": async (deviceId, roomId, opts) => {
            const { joinFromDevice } = await import("../sdk/system/sync.ts");
            return joinFromDevice(
              deviceId as string,
              roomId as string,
              (opts as { localRoot?: string } | undefined) ?? {},
            );
          },
          "vnet.setConfig": async (next) => {
            const vnet = await ensureVnet();
            await vnet.setConfig(next as VnetConfig);
            return { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) };
          },
          "vnet.enable": async (opts) => {
            const vnet = await ensureVnet();
            await vnet.enable((opts as { persist?: boolean } | undefined) ?? {});
            return { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) };
          },
          "vnet.disable": async (opts) => {
            const vnet = await ensureVnet();
            await vnet.disable((opts as { persist?: boolean } | undefined) ?? {});
            return { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) };
          },
          "vnet.applyWanPrefs": async (prefs) => {
            const vnet = await ensureVnet();
            const error = await vnet.applyWanPrefs(prefs as WanPrefs);
            return {
              error,
              state: { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) },
            };
          },
          "appletalk.confirmWritesStop": async (action) => {
            const { confirmMacWritesStop } = await import("../sdk/system/appletalk.ts");
            return confirmMacWritesStop(action as string);
          },
          "smb.confirmWritesStop": async (action) => {
            const { confirmSmbWritesStop } = await import("../sdk/system/smb.ts");
            return confirmSmbWritesStop(action as string);
          },
          "yorenet.ensureOnline": async () => {
            const yorenet = await ensureYorenet();
            return yorenet.ensureOnline();
          },
          "yorenet.disconnect": async () => {
            const yorenet = await ensureYorenet();
            return yorenet.disconnect();
          },
          "nostr.account": async () => {
            const { account } = await import("../sdk/system/nostr.ts");
            return account();
          },
          "neighbors.getIdentity": async () => {
            const { getIdentity } = await import("../sdk/system/neighbors/identity.ts");
            return getIdentity();
          },
          "neighbors.setHostname": async (name) => {
            const { setHostname } = await import("../sdk/system/neighbors/identity.ts");
            return setHostname(name as string);
          },
          "neighbors.getSharedPaths": async () => {
            const { getSharedPaths } = await import("../sdk/system/neighbors/identity.ts");
            return getSharedPaths();
          },
          "neighbors.setSharedPaths": async (paths) => {
            const { setSharedPaths } = await import("../sdk/system/neighbors/identity.ts");
            return setSharedPaths(paths as string[] | null);
          },
          "neighbors.getSharingEnabled": async () => {
            const { getSharingEnabled } = await import("../sdk/system/neighbors/identity.ts");
            return getSharingEnabled();
          },
          "neighbors.setSharingEnabled": async (enabled) => {
            const { setSharingEnabled } = await import("../sdk/system/neighbors/identity.ts");
            return setSharingEnabled(enabled as boolean);
          },
          "sharing.computerName": async () => {
            const { computerName } = await import("../sdk/system/sharing.ts");
            return computerName();
          },
          "sharing.setComputerName": async (name) => {
            const { setComputerName } = await import("../sdk/system/sharing.ts");
            return setComputerName(name as string);
          },
          "sharing.setFileSharing": async (on) => {
            const { setFileSharing } = await import("../sdk/system/sharing.ts");
            return setFileSharing(on as boolean);
          },
          "sharing.shareFolder": async (path) => {
            const { shareFolder } = await import("../sdk/system/sharing.ts");
            return shareFolder(path as string);
          },
          "sharing.unshareFolder": async (path) => {
            const { unshareFolder } = await import("../sdk/system/sharing.ts");
            return unshareFolder(path as string);
          },
          "sharing.setWebServing": async (on) => {
            const { setWebServing } = await import("../sdk/system/sharing.ts");
            return setWebServing(on as boolean);
          },
          "sharing.setShellServing": async (on) => {
            const { setShellServing } = await import("../sdk/system/sharing.ts");
            return setShellServing(on as boolean);
          },
          "contacts.load": async () => {
            const { load } = await import("../sdk/system/contacts.ts");
            return load();
          },
          "contacts.save": async (cards) => {
            const { save } = await import("../sdk/system/contacts.ts");
            return save(cards as Parameters<typeof save>[0]);
          },
          "contacts.upsert": async (card) => {
            const { upsert } = await import("../sdk/system/contacts.ts");
            return upsert(card as Parameters<typeof upsert>[0]);
          },
          "contacts.remove": async (cardId) => {
            const { remove } = await import("../sdk/system/contacts.ts");
            return remove(cardId as string);
          },
          "shellServer.forgetPeer": async (pubkey) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { forgetShellPeer } = await import("../sdk/system/shell-server/config.ts");
            return forgetShellPeer(pubkey as string);
          },
          "remoteDesktop.setEnabled": async (on) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopEnabled } = await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopEnabled(on as boolean);
          },
          "remoteDesktop.setClipboardSync": async (mode) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopClipboardSync } =
              await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopClipboardSync(mode as ClipboardSyncMode);
          },
          "remoteDesktop.setMaxViewers": async (count) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopMaxViewers } = await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopMaxViewers(count as number);
          },
          "remoteDesktop.setAllowResize": async (on) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopAllowResize } = await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopAllowResize(on as boolean);
          },
          "remoteDesktop.setAudioEnabled": async (on) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopAudioEnabled } =
              await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopAudioEnabled(on as boolean);
          },
          "remoteDesktop.setAllowPointerLock": async (on) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { setRemoteDesktopAllowPointerLock } =
              await import("../sdk/system/remote-desktop.ts");
            return setRemoteDesktopAllowPointerLock(on as boolean);
          },
          "remoteDesktop.forgetPeer": async (pubkey) => {
            if (remoteDesktopControlActive() || remoteDesktopInputActive()) return false;
            const { forgetRemoteDesktopPeer } = await import("../sdk/system/remote-desktop.ts");
            return forgetRemoteDesktopPeer(pubkey as string);
          },
          "remoteDesktop.createInvite": async () => {
            const host = await ensureRemoteDesktopHost();
            return host.createRemoteDesktopInvite();
          },
          "remoteDesktop.stopSession": async (sid) => {
            const host = await ensureRemoteDesktopHost();
            host.stopRemoteDesktopSession(typeof sid === "string" ? sid : undefined);
          },
          "webStorage.kvGet": async (key) => {
            const { kvGet } = await import("../sdk/system/web/storage.ts");
            return kvGet(key as string);
          },
          "webStorage.kvSet": async (key, value) => {
            const { kvSet } = await import("../sdk/system/web/storage.ts");
            return kvSet(key as string, value);
          },
          "webStorage.kvDelete": async (key) => {
            const { kvDelete } = await import("../sdk/system/web/storage.ts");
            return kvDelete(key as string);
          },
          "webStorage.kvClear": async () => {
            const { kvClear } = await import("../sdk/system/web/storage.ts");
            return kvClear();
          },
          "webStorage.kvSnapshot": async () => {
            const { kvSnapshot } = await import("../sdk/system/web/storage.ts");
            return kvSnapshot();
          },
          "webStorage.kvVersions": async (key) => {
            const { kvVersions } = await import("../sdk/system/web/storage.ts");
            return kvVersions(key as string);
          },
          "webStorage.kvVersionedKeys": async () => {
            const { kvVersionedKeys } = await import("../sdk/system/web/storage.ts");
            return kvVersionedKeys();
          },
          "webStorage.kvRestore": async (key, value) => {
            const { kvRestore } = await import("../sdk/system/web/storage.ts");
            return kvRestore(key as string, value);
          },
          "webStorage.kvDeleteVersions": async (key) => {
            const { kvDeleteVersions } = await import("../sdk/system/web/storage.ts");
            return kvDeleteVersions(key as string);
          },
          "webLog.clear": async () => {
            const log = await ensureWebLog();
            log.clearLog();
          },
        }),
      );
      own(
        registerDesktopWorkerStateBridge({
          readInitState: () => ({
            ...(readVnetSnapshot() ? { vnet: readVnetSnapshot() } : {}),
            yorenetRelayCount: loadedYorenet ? loadedYorenet.getRelayCount() : 0,
            remoteDesktop: readRemoteDesktopSnapshot(),
            webRequestLog: readWebLogSnapshot(),
          }),
          attachWorker(emitter) {
            let disposed = false;
            let lastRemoteJson = JSON.stringify(readRemoteDesktopSnapshot());
            const pushRemote = (force = false) => {
              if (disposed) return;
              const snap = readRemoteDesktopSnapshot();
              const json = JSON.stringify(snap);
              if (!force && json === lastRemoteJson) return;
              lastRemoteJson = json;
              emitter.pushRemoteDesktopState(snap);
            };
            let offAvail: (() => void) | null = null;
            void ensureRemoteDesktop()
              .then((rd) => {
                if (disposed) return;
                pushRemote(false);
                offAvail = rd.onRemoteDesktopAvailabilityChanged(() => {
                  pushRemote(false);
                });
              })
              .catch(() => undefined);
            const offControl = onRemoteDesktopControlChange(() => {
              pushRemote(false);
            });
            let webLogUnsub: (() => void) | null = null;
            let webLogWanted = false;
            return {
              refreshBeforeShow() {
                if (disposed) return;
                const vnetSnap = readVnetSnapshot();
                if (vnetSnap) emitter.pushVnetState(vnetSnap);
                emitter.pushYorenetRelayCount(loadedYorenet ? loadedYorenet.getRelayCount() : 0);
                pushRemote(true);
                if (loadedWebLog) emitter.pushWebRequestLog(readWebLogSnapshot(), null, false);
              },
              refreshYorenetRelayCount() {
                if (!disposed)
                  emitter.pushYorenetRelayCount(loadedYorenet ? loadedYorenet.getRelayCount() : 0);
              },
              setWebRequestLogSubscribed(active) {
                webLogWanted = active;
                if (!active) {
                  webLogUnsub?.();
                  webLogUnsub = null;
                  return;
                }
                if (webLogUnsub) return;
                void ensureWebLog()
                  .then((log) => {
                    if (disposed || !webLogWanted || webLogUnsub) return;
                    emitter.pushWebRequestLog(readWebLogSnapshot(), null, false);
                    webLogUnsub = log.subscribe((entry) => {
                      if (!disposed) emitter.pushWebRequestLog(readWebLogSnapshot(), entry, true);
                    });
                  })
                  .catch(() => undefined);
              },
              dispose() {
                disposed = true;
                webLogWanted = false;
                webLogUnsub?.();
                webLogUnsub = null;
                offAvail?.();
                offAvail = null;
                offControl();
              },
            };
          },
        }),
      );
    },
  };
}

function createNetworkBootService(): DesktopBootService {
  let active = true;
  let virtualNetwork: typeof VirtualNetwork | null = null;
  let networkRestore: Promise<void> = Promise.resolve();
  return {
    afterShellMounted(own) {
      // The tray container exists now. Subscribe to uplink changes even when
      // TCP/IP starts disabled, so enabling it later still narrates the dial.
      own(initNetwork());
      own(initInternetToast());
      own(initAppleTalkTrigger());
      own(initSmbTrigger());
      if (readLocalStorage("yore.vnet.enabled") !== "0") {
        networkRestore = import("../sdk/system/vnet.ts")
          .then((vnet) => {
            virtualNetwork = vnet;
            loadedVnet = vnet;
            if (active) return vnet.restore();
            return undefined;
          })
          .catch((error: unknown) => {
            console.error("[desktop] virtual network restore failed:", error);
          });
      }
    },
    beforeStartupItems(own) {
      own(installAwareness());
    },
    beginShutdown() {
      active = false;
      // Cancel publication synchronously when loaded. TCP/IP might have been
      // enabled in Settings after boot, so also stop it when restore never ran.
      const shutdown = virtualNetwork
        ? virtualNetwork.disable({ persist: false })
        : import("../sdk/system/vnet.ts").then((vnet) => vnet.disable({ persist: false }));
      return Promise.allSettled([networkRestore, shutdown]).then((results) => {
        for (const result of results) if (result.status === "rejected") throw result.reason;
      });
    },
  };
}

export const DESKTOP_BOOT_SERVICES: DesktopBootServices = [
  createNetworkBootService,
  createWorkerDesktopServices,
];
