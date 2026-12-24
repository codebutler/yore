// The AppleTalk service over the real desktop: the virtual network, the
// sharing settings, the VFS and the station worker. Loaded lazily by
// startAppleTalk() (sdk/system/appletalk.ts) — never at boot.

import { mayServe } from "../../sharing/internal/where-it-leads.ts";
import { onPageHide } from "../../../platform/lifecycle.ts";
import { on as busOn } from "../../bus.ts";
import { notify } from "../../notify.ts";
import * as files from "../../files.ts";
import {
  getIdentity,
  getIdentitySync,
  hostnameProp,
  sharedPathsProp,
  sharingEnabledProp,
} from "../../neighbors/identity.ts";
import { changeableFolders } from "../../neighbors/internal/changeable-folders.ts";
import * as yfpClient from "../../neighbors/internal/client.ts";
import { getRoster } from "../../neighbors/internal/lobby.ts";
import { TOPIC_ROSTER_CHANGED } from "../../neighbors/internal/protocol.ts";
import { createStationClient } from "./client.ts";
import { installDump } from "./debug.ts";
import { DesktopDb } from "./desktop-db.ts";
import { registerNeighborSource } from "../../neighbors/internal/sources.ts";
import { AppleTalkNeighbors } from "./neighbors-source.ts";
import { PeerChooserGateway } from "./peer-gateway.ts";
import { AppleTalkService, type AppleTalkStatus, type ServiceDeps } from "./service.ts";
import type { VolumeVfs } from "./volumes.ts";

/** files' QUOTA_HEADROOM (vfs-instance.ts): what large writes leave free. */
const QUOTA_HEADROOM = 256 * 1024 * 1024;

const vfs: VolumeVfs = {
  list: files.list,
  stat: files.stat,
  readBlob: files.readBlob,
  readFork: async (path, name) => {
    const fork: unknown = await files.readFork(path, name);
    return fork instanceof Blob ? fork : null;
  },
  write: (path, record, opts) => files.write(path, record, opts),
  patch: (path, fields, opts) => files.patch(path, fields, opts),
  renameById: (id, to) => files.renameById(id, to),
  removeById: (id) => files.removeById(id),
  statById: (id) => files.statById(id),
  writeById: (id, record, opts) => files.writeById(id, record, opts),
  patchById: (id, fields, opts) => files.patchById(id, fields, opts),
  isWritablePath: (path) => files.isWritablePath(path),
  beginSession: (path) => files.beginSession(path, { app: "appletalk" }),
  quotaShortfall: (bytes) => files.storageQuotaShortfall(bytes),
  pathFor: (id) => files.pathFor(id),
  keepOld: async (id) => (await files.checkpointById(id)) !== null,
  changes: changeableFolders,
  async freeBytes() {
    // The browser's storage estimate, less the headroom
    // files.storageQuotaShortfall keeps, so the space a Mac is told of is
    // space a commit is allowed to use. No estimate: unknown (the volume
    // then offers the per-file cap).
    const host: { navigator?: { storage?: { estimate?: StorageManager["estimate"] } } } =
      globalThis;
    const estimate = await host.navigator?.storage?.estimate?.().catch(() => undefined);
    if (!estimate?.quota) return null;
    return Math.max(0, estimate.quota - (estimate.usage ?? 0) - QUOTA_HEADROOM);
  },
};

/** Builds the service over the real desktop and starts it. */
export async function wireAppleTalk(
  setStatus: (status: AppleTalkStatus) => void,
): Promise<AppleTalkService> {
  let lan: ServiceDeps["lan"] = null;
  try {
    const vnet = await import("../../vnet.ts");
    lan = {
      state() {
        const status = vnet.getStatus();
        const attached = status.ports.filter((p) => p.attached);
        return {
          enabled: status.enabled,
          guests: attached.length,
          ports: attached.map((p) => p.id),
        };
      },
      onChange: (fn) => busOn(vnet.TOPIC_VNET_STATE, fn),
      attach: (stream, mac) => vnet.addHostPort(stream, { mac }),
    };
  } catch (error) {
    console.warn("[appletalk] the virtual network is not available here:", error);
  }
  // The sharing record must be loaded before the props mean anything.
  await getIdentity().catch((error: unknown) => {
    console.warn("[appletalk] the sharing settings did not load:", error);
  });
  const desktopDb = new DesktopDb({
    storage: {
      async load() {
        const path = `${files.appDataFolder("appletalk")}/desktop-db.json`;
        const entry = await files.stat(path);
        if (!entry) return null;
        return (await files.readBlob(path)).text();
      },
      async save(json) {
        const dir = files.appDataFolder("appletalk");
        if (!(await files.stat(dir))) await files.mkdir(dir);
        const blob = new Blob([json], { type: "application/json" });
        await files.write(`${dir}/desktop-db.json`, {
          type: "file",
          mime: "application/json",
          blob,
          size: blob.size,
        });
      },
    },
  });
  const service = new AppleTalkService({
    lan,
    sharing: {
      state: () => ({
        on: sharingEnabledProp.get(),
        folders: sharedPathsProp.get(),
        home: files.folder("home"),
        name: hostnameProp.get(),
      }),
      onChange(fn) {
        const offs = [
          sharingEnabledProp.on(() => {
            fn();
          }),
          sharedPathsProp.on(() => {
            fn();
          }),
          hostnameProp.on(() => {
            fn();
          }),
        ];
        return () => {
          offs.forEach((off) => {
            off();
          });
        };
      },
    },
    vfs,
    mayServe,
    desktopDb,
    spawn: (handlers) => createStationClient(handlers),
    setStatus,
    notify: (text, title) =>
      notify(text, title ? { title, timeout: 0 } : { title: "AppleShare", timeout: 8000 }),
  });
  // The client role: classic Macs in Filer ▸ Neighbors. Registered here,
  // when the service first starts (a guest attached), so a desktop that
  // never runs a VM never loads any of it.
  const macs = new AppleTalkNeighbors({ lan: () => lan?.state() ?? null });
  service.setClientRole(macs);
  registerNeighborSource(macs.source);
  // YoreNet-neighbors-in-Chooser: each online YoreNet peer with shared folders
  // appears as an AppleShare server to classic Macs on the Yore LAN.
  const peerGateway = new PeerChooserGateway({
    peers: {
      list: () => getRoster().map((p) => ({ pubkey: p.pubkey, hostname: p.hostname })),
      onChange: (fn) => busOn(TOPIC_ROSTER_CHANGED, fn),
      onShareListChange: (fn) => yfpClient.onShareListChange(fn),
    },
    peerFs: {
      list: (pubkey, path) => yfpClient.list(pubkey, path),
      stat: (pubkey, path) => yfpClient.stat(pubkey, path),
      read: (pubkey, path) => yfpClient.read(pubkey, path),
      watchOpen: (pubkey, path) => {
        yfpClient.watchOpen(pubkey, path);
      },
      watchClose: (pubkey, path) => yfpClient.watchClose(pubkey, path),
    },
    selfPubkey: () => getIdentitySync()?.pubkey ?? null,
    hostName: () => hostnameProp.get(),
  });
  service.setPeerGateway(peerGateway);
  installDump(
    () => ({
      server: service.status,
      station: service.stationRunning,
      macs: macs.dump(),
      peers: peerGateway.activePeers(),
    }),
    (op, payload) => service.debugRequest(op, payload),
  );
  service.start();
  // The page may go before the files are due. What a browser still stores
  // then is up to it.
  onPageHide(() => void service.stored());
  return service;
}
