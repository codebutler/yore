import type { DesktopBootService, DesktopBootServices } from "./boot-services.ts";
import { followPresence } from "../sdk/system/contacts/internal/follow.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { initInternetToast } from "./internet-toast.ts";
import { initAppleTalkTrigger } from "./appletalk-trigger.ts";
import { initSmbTrigger } from "./smb-trigger.ts";
import { installAwareness } from "./awareness.ts";
import { audioNow, ensureAudio, readFrequencyData, readWaveData } from "../sdk/platform/audio.ts";
import {
  onRemoteDesktopControlChange,
  remoteDesktopControlActive,
  remoteDesktopInputActive,
} from "../sdk/platform/desktop-remote-input.ts";
import type * as VirtualNetwork from "../sdk/system/vnet.ts";
import type { VnetConfig } from "../sdk/system/vnet/config.ts";
import { loadEnabledPref } from "../sdk/system/vnet/internal/enabled-pref.ts";
import type { WanPrefs } from "../sdk/system/vnet/wan/config.ts";
import type * as YoreNet from "../sdk/system/yorenet.ts";
import type * as RemoteDesktopHost from "../sdk/net/remote-desktop-host.ts";
import type * as WebRequestLog from "../sdk/system/web/request-log.ts";
import type * as RemoteDesktop from "../sdk/system/remote-desktop.ts";
import type { ClipboardSyncMode } from "../sdk/system/remote-desktop.ts";
import type * as Identity from "../sdk/system/identity.ts";
import type * as Mail from "../sdk/system/mail.ts";
import type { ByteChannel, Room, RoomChannel } from "../sdk/net/rooms.ts";
import type { RoomProof } from "../sdk/system/yorenet/internal/peer-proof.ts";
import type { JsonValue } from "../sdk/std/json-value.ts";
import type { ProgramSource } from "../sdk/system/program/internal/program.ts";
import { on as busOn } from "../sdk/system/bus.ts";
import { CancelError } from "../sdk/system/packages/cancel.ts";
import type { RemovalTold } from "../sdk/system/packages/internal/removal.ts";
import { relayCount } from "../sdk/system/yorenet/internal/relay-count.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
} from "../sdk/system/apps/internal/worker/worker-service-handlers.ts";

let loadedVnet: typeof VirtualNetwork | null = null;
let loadedRemoteDesktop: typeof RemoteDesktop | null = null;
let loadedRemoteDesktopHost: typeof RemoteDesktopHost | null = null;
let loadedWebLog: typeof WebRequestLog | null = null;
let loadedIdentity: typeof Identity | null = null;
let loadedMail: typeof Mail | null = null;

async function ensureVnet(): Promise<typeof VirtualNetwork> {
  if (!loadedVnet) loadedVnet = await import("../sdk/system/vnet.ts");
  return loadedVnet;
}

function ensureYorenet(): Promise<typeof YoreNet> {
  return import("../sdk/system/yorenet.ts");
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

async function ensureIdentity(): Promise<typeof Identity> {
  if (!loadedIdentity) loadedIdentity = await import("../sdk/system/identity.ts");
  return loadedIdentity;
}

async function ensureMail(): Promise<typeof Mail> {
  if (!loadedMail) loadedMail = await import("../sdk/system/mail.ts");
  return loadedMail;
}

async function wrapPackageCancel<T>(run: () => Promise<T>): Promise<unknown> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CancelError) {
      return {
        __yorePackageCancel: true,
        pkgId: error.pkgId,
        installed: [...error.installed],
      };
    }
    throw error;
  }
}

function cloneableVnetStatus(status: ReturnType<typeof VirtualNetwork.getStatus>) {
  return {
    ...status,
    yore6: {
      enabled: status.yore6.enabled,
      activeConnections: status.yore6.activeConnections,
      bindings: status.yore6.bindings.map(({ owner, identity, port, protocol, dnsZone }) => ({
        owner,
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
          "packages.remove": async (id, told) => {
            const { removeById } = await import("../sdk/system/packages/internal/manage.ts");
            return removeById(id as string, told as RemovalTold | null);
          },
          "packages.ensureDisc": async (id) =>
            wrapPackageCancel(async () => {
              const { ensureDisc } = await import("../sdk/system/packages.ts");
              return ensureDisc(id as string);
            }),
          "packages.ensurePackage": async (id) =>
            wrapPackageCancel(async () => {
              const { ensurePackage } = await import("../sdk/system/packages.ts");
              return ensurePackage(id as string);
            }),
          "packages.ensureApp": async (appId) =>
            wrapPackageCancel(async () => {
              const { ensureApp } = await import("../sdk/system/packages.ts");
              return ensureApp(appId as string);
            }),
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
          "sync.answer": async (id, question, choice) => {
            const { answer } = await import("../sdk/system/sync.ts");
            return answer(id as string, question as string, choice as string);
          },
          "sync.moveShare": async (id, folder) => {
            const { moveShare } = await import("../sdk/system/sync.ts");
            return moveShare(id as string, folder as string);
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
          "vnet.connectTailscale": async (opts) => {
            const vnet = await ensureVnet();
            const error = await vnet.connectTailscale(
              opts as Parameters<typeof vnet.connectTailscale>[0],
            );
            return {
              error,
              state: { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) },
            };
          },
          "vnet.loginTailscaleWithAuthKey": async (authKey) => {
            const vnet = await ensureVnet();
            const error = await vnet.loginTailscaleWithAuthKey(authKey as string);
            return {
              error,
              state: { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) },
            };
          },
          "vnet.disconnectTailscale": async () => {
            const vnet = await ensureVnet();
            await vnet.disconnectTailscale();
            return { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) };
          },
          "vnet.logoutTailscale": async () => {
            const vnet = await ensureVnet();
            await vnet.logoutTailscale();
            return { config: vnet.getConfig(), status: cloneableVnetStatus(vnet.getStatus()) };
          },
          "appletalk.confirmWritesStop": async (action) => {
            const { confirmMacWritesStop } = await import("../sdk/system/appletalk.ts");
            return confirmMacWritesStop(action as string);
          },
          "appletalk.storeWrites": async () => {
            const { storeMacWrites } = await import("../sdk/system/appletalk.ts");
            await storeMacWrites();
          },
          "smb.confirmWritesStop": async (action) => {
            const { confirmSmbWritesStop } = await import("../sdk/system/smb.ts");
            return confirmSmbWritesStop(action as string);
          },
          "smb.storeWrites": async () => {
            const { storeSmbWrites } = await import("../sdk/system/smb.ts");
            await storeSmbWrites();
          },
          "yorenet.ensureOnline": async () => {
            const yorenet = await ensureYorenet();
            return yorenet.ensureOnline();
          },
          "yorenet.disconnect": async () => {
            const yorenet = await ensureYorenet();
            return yorenet.disconnect();
          },
          "yorenet.noteActivity": async (direction) => {
            const yorenet = await ensureYorenet();
            yorenet.noteActivity(typeof direction === "string" ? direction : undefined);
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
          "neighbors.getSharingEnabled": async () => {
            const { getSharingEnabled } = await import("../sdk/system/neighbors/identity.ts");
            return getSharingEnabled();
          },
          "neighbors.setSharingEnabled": async (enabled) => {
            const { setSharingEnabled } = await import("../sdk/system/neighbors/identity.ts");
            return setSharingEnabled(enabled as boolean);
          },
          "neighbors.mountVolume": async (path, opts) => {
            const { mountVolume } = await import("../sdk/system/neighbors.ts");
            return mountVolume(
              path as string,
              (opts as { holder?: string; prompt?: boolean; signInAs?: boolean } | undefined) ?? {},
            );
          },
          "neighbors.unmountVolume": async (path, opts) => {
            const { unmountVolume } = await import("../sdk/system/neighbors.ts");
            return unmountVolume(path as string, (opts as { holder?: string } | undefined) ?? {});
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
          "webStorage.kvKeep": async (writes) => {
            const { kvKeep } = await import("../sdk/system/web/storage.ts");
            return kvKeep(writes as [string, unknown][]);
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
          "identity.me": async () => {
            const identity = await ensureIdentity();
            return identity.publicIdentity();
          },
          "identity.setScreenName": async (name) => {
            const identity = await ensureIdentity();
            return identity.setScreenName(name as string);
          },
          "identity.setProfile": async (text) => {
            const identity = await ensureIdentity();
            return identity.setProfile(text as string);
          },
          "identity.setCard": async (card) => {
            const identity = await ensureIdentity();
            return identity.setCard(card as Identity.ContactCard);
          },
          "identity.sign": async (message) => {
            const identity = await ensureIdentity();
            const bytes =
              message instanceof Uint8Array ? message : new Uint8Array(message as ArrayBufferLike);
            return identity.sign(bytes);
          },
          "identity.signSystem": async (signer, tag, fields) => {
            const { signSystem } =
              await import("../sdk/system/identity/internal/system-signature.ts");
            return signSystem(
              signer as string,
              tag as Parameters<typeof signSystem>[1],
              fields as Parameters<typeof signSystem>[2],
            );
          },
          "mail.list": async (folder) => {
            const mail = await ensureMail();
            return mail.list(folder as Mail.MailFolder);
          },
          "mail.read": async (id) => {
            const mail = await ensureMail();
            return mail.read(id as string);
          },
          "mail.proofFor": async (id) => {
            const mail = await ensureMail();
            return mail.proofFor(id as string);
          },
          "mail.markRead": async (id) => {
            const mail = await ensureMail();
            return mail.markRead(id as string);
          },
          "mail.moveToTrash": async (id) => {
            const mail = await ensureMail();
            return mail.moveToTrash(id as string);
          },
          "mail.remove": async (id) => {
            const mail = await ensureMail();
            return mail.remove(id as string);
          },
          "mail.saveDraft": async (draft, id) => {
            const mail = await ensureMail();
            return mail.saveDraft(draft as Mail.MailDraft, typeof id === "string" ? id : undefined);
          },
          "mail.send": async (letter, opts) => {
            const mail = await ensureMail();
            return mail.send(
              letter as Mail.MailDraft,
              (opts as { draftId?: string } | undefined) ?? {},
            );
          },
          "mail.connect": async () => {
            const mail = await ensureMail();
            return mail.connect();
          },
          "mail.addPeer": async (pubkey, screenName) => {
            const mail = await ensureMail();
            return mail.addPeer(pubkey as string, typeof screenName === "string" ? screenName : "");
          },
          "droplets.saveAsDroplet": async (inode) => {
            const { saveAsDroplet } = await import("../sdk/wren/droplets.ts");
            return saveAsDroplet(inode as string);
          },
          "droplets.noteScriptEdited": async (fileId, from, to, libraries) => {
            const { noteScriptEdited } = await import("../sdk/system/scripting.ts");
            return noteScriptEdited(
              fileId as string,
              from as string,
              to as string,
              libraries as Readonly<Record<string, string>>,
            );
          },
          "droplets.wasWrittenHere": async (source) => {
            const { wasWrittenHere } =
              await import("../sdk/system/scripting/internal/script-run.ts");
            return wasWrittenHere(source as ProgramSource);
          },
          "droplets.noteAppMade": async (id, project, libraries, from) => {
            const { noteAppMade } = await import("../sdk/system/scripting.ts");
            return noteAppMade(
              id as string,
              project as string,
              libraries as Readonly<Record<string, string>>,
              from as ProgramSource,
            );
          },
          "audio.beep": async (opts) => {
            const { beep } = await import("../sdk/system/audio.ts");
            beep((opts as Parameters<typeof beep>[0] | undefined) ?? {});
          },
          "audio.tone": async (opts) => {
            const { tone } = await import("../sdk/system/audio.ts");
            tone((opts as Parameters<typeof tone>[0] | undefined) ?? {});
          },
          "audio.now": () => {
            ensureAudio();
            return audioNow();
          },
          "audio.spectrum": () => {
            ensureAudio();
            return readFrequencyData() ?? new Uint8Array(64);
          },
          "audio.waveform": () => {
            ensureAudio();
            return readWaveData() ?? new Uint8Array(2048);
          },
          "files.openEntry": async (entry, parent) => {
            const { openEntry } = await import("../sdk/system/files/internal/file-opener.ts");
            return openEntry(
              entry as Parameters<typeof openEntry>[0],
              (parent as Parameters<typeof openEntry>[1]) ?? null,
            );
          },
          "files.openEntryWith": async (appId, entry, parent) => {
            const { openEntryWith } = await import("../sdk/system/files/internal/file-opener.ts");
            return openEntryWith(
              typeof appId === "string" ? appId : "",
              entry as Parameters<typeof openEntryWith>[1],
              (parent as Parameters<typeof openEntryWith>[2]) ?? null,
            );
          },
        }),
      );
      own(
        registerDesktopWorkerStateBridge({
          readInitState: () => ({
            ...(readVnetSnapshot() ? { vnet: readVnetSnapshot() } : {}),
            yorenetRelayCount: relayCount(),
            remoteDesktop: readRemoteDesktopSnapshot(),
            webRequestLog: readWebLogSnapshot(),
            identity: loadedIdentity ? loadedIdentity.currentIdentity() : null,
            mailPeers: loadedMail ? loadedMail.peers() : [],
            wrenBootstrapUrl: new URL("../sdk/wren/bootstrap-worker-bindings.ts", import.meta.url)
              .href,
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
            void ensureIdentity()
              .then((id) => {
                if (!disposed) emitter.pushIdentity(id.currentIdentity());
              })
              .catch(() => undefined);
            const offControl = onRemoteDesktopControlChange(() => {
              pushRemote(false);
            });
            const offMailRoster = busOn("yore.mail.roster", () => {
              if (!disposed && loadedMail) emitter.pushMailPeers(loadedMail.peers());
            });
            let webLogUnsub: (() => void) | null = null;
            let webLogWanted = false;
            interface OwnedWorkerRoom {
              readonly room: Room;
              readonly channels: Map<string, RoomChannel | ByteChannel>;
              /** Its peers' proofs, once the worker asks for them. */
              proof?: Promise<RoomProof>;
              /** Tells the worker what a peer has proven, unless it knows. */
              tellProof?: (peerId: string) => void;
            }
            const workerRooms = new Map<number, OwnedWorkerRoom>();
            return {
              refreshBeforeShow() {
                if (disposed) return;
                const vnetSnap = readVnetSnapshot();
                if (vnetSnap) emitter.pushVnetState(vnetSnap);
                emitter.pushYorenetRelayCount(relayCount());
                pushRemote(true);
                if (loadedWebLog) emitter.pushWebRequestLog(readWebLogSnapshot(), null, false);
                if (loadedIdentity) emitter.pushIdentity(loadedIdentity.currentIdentity());
                if (loadedMail) emitter.pushMailPeers(loadedMail.peers());
              },
              refreshYorenetRelayCount() {
                if (!disposed) emitter.pushYorenetRelayCount(relayCount());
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
              handleService(name, args) {
                if (name === "rooms.join") {
                  return (async () => {
                    const roomId = args[0] as number;
                    const roomName = args[1] as string;
                    const opts = (args[2] as { app?: string; password?: string } | undefined) ?? {};
                    const { join } = await import("../sdk/net/rooms.ts");
                    const room = await join(roomName, opts);
                    if (disposed) {
                      room.leave();
                      return { peerId: room.peerId, peers: [] };
                    }
                    workerRooms.set(roomId, { room, channels: new Map() });
                    room.onJoin((peerId) => {
                      if (!disposed) emitter.pushRoomEvent(roomId, "join", peerId);
                    });
                    room.onLeave((peerId) => {
                      if (!disposed) emitter.pushRoomEvent(roomId, "leave", peerId);
                    });
                    return { peerId: room.peerId, peers: room.peers() };
                  })();
                }
                if (name === "rooms.prove") {
                  const [roomId, peerId, key] = args as [number, string | null, string | null];
                  const owned = workerRooms.get(roomId);
                  if (!owned) return Promise.resolve();
                  owned.proof ??= (async () => {
                    const { roomProof } = await import("../sdk/net/internal/room-proof.ts");
                    const { room } = owned;
                    const proof = roomProof(room);
                    const told = new Map<string, string>();
                    const tell = (peer: string) => {
                      const now = {
                        standing: proof.standing(peer),
                        key: proof.keyOf(peer),
                        link: proof.linkOf(peer),
                      };
                      const text = JSON.stringify(now);
                      if (disposed || peer === room.peerId || told.get(peer) === text) return;
                      told.set(peer, text);
                      emitter.pushRoomProof(roomId, peer, now);
                    };
                    owned.tellProof = tell;
                    proof.onChange(tell);
                    return proof;
                  })();
                  return owned.proof.then((proof) => {
                    if (peerId) proof.ask(peerId, key ?? undefined);
                  });
                }
                if (name === "rooms.openChannel") {
                  const roomId = args[0] as number;
                  const channelName = args[1] as string;
                  const binary = Boolean(args[2]);
                  const owned = workerRooms.get(roomId);
                  if (!owned) return Promise.resolve();
                  if (!owned.channels.has(channelName)) {
                    if (binary) {
                      const ch = owned.room.byteChannel(channelName);
                      owned.channels.set(channelName, ch);
                      ch.onMessage((msg) => {
                        if (!disposed) {
                          owned.tellProof?.(msg.from);
                          emitter.pushRoomMessage(
                            roomId,
                            channelName,
                            true,
                            msg.from,
                            msg.bytes,
                            msg.meta,
                          );
                        }
                      });
                    } else {
                      const ch = owned.room.channel(channelName);
                      owned.channels.set(channelName, ch);
                      ch.onMessage((msg) => {
                        if (!disposed) {
                          owned.tellProof?.(msg.from);
                          emitter.pushRoomMessage(
                            roomId,
                            channelName,
                            false,
                            msg.from,
                            msg.data,
                            null,
                          );
                        }
                      });
                    }
                  }
                  return Promise.resolve();
                }
                if (name === "rooms.send") {
                  const roomId = args[0] as number;
                  const channelName = args[1] as string;
                  const binary = Boolean(args[2]);
                  const data = args[3];
                  const to = typeof args[4] === "string" ? args[4] : undefined;
                  const meta = args[5] as JsonValue | null;
                  const owned = workerRooms.get(roomId);
                  if (!owned) return Promise.resolve();
                  const ch = owned.channels.get(channelName);
                  if (!ch) return Promise.resolve();
                  if (binary) {
                    const bytes =
                      data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBufferLike);
                    (ch as ByteChannel).send(bytes, to, meta ?? undefined);
                  } else {
                    (ch as RoomChannel).send(data as JsonValue, to);
                  }
                  return Promise.resolve();
                }
                if (name === "rooms.leave") {
                  const roomId = args[0] as number;
                  const owned = workerRooms.get(roomId);
                  if (owned) {
                    workerRooms.delete(roomId);
                    void owned.proof?.then((proof) => {
                      proof.stop();
                    });
                    owned.room.leave();
                  }
                  return Promise.resolve();
                }
                return undefined;
              },
              dispose() {
                disposed = true;
                for (const owned of workerRooms.values()) {
                  try {
                    owned.room.leave();
                  } catch {
                    /* Best-effort teardown on worker exit. */
                  }
                }
                workerRooms.clear();
                offMailRoster();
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
      if (loadEnabledPref()) {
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
      // Linked address-book cards follow what their people publish whenever
      // they are seen on YoreNet, whether or not Cards is open.
      own(followPresence());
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
