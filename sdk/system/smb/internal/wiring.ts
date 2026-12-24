// Live wiring of the SMB service onto Yore's real desktop: virtual network
// (sdk/system/vnet.ts), sharing settings, VFS, Filer ▸ Neighbors, and YoreNet
// Peer Gateway. Loaded lazily by startSmb() (sdk/system/smb.ts) — never at boot.

import { mayServe } from "../../sharing/internal/where-it-leads.ts";
import { onPageHide } from "../../../platform/lifecycle.ts";
import { on as busOn } from "../../bus.ts";
import * as files from "../../files.ts";
import { notify } from "../../notify.ts";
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
import { registerNeighborSource } from "../../neighbors/internal/sources.ts";
import { connSurface, registerService, registerUdpService } from "../../vnet/internal/services.ts";
import type * as VirtualNetwork from "../../vnet.ts";
import { parseCidr } from "../../vnet/internal/config.ts";
import { installDump } from "./debug.ts";
import { SmbNeighbors } from "./neighbors-source.ts";
import { SmbPeerGateway } from "./peer-gateway.ts";
import { SmbService, type SmbLanHooks, type SmbStatus } from "./service.ts";
import type { ShareVfs } from "./shares.ts";
import { createDirectSmbEngine, spawnSmbWorkerEngine } from "./worker-client.ts";

const QUOTA_HEADROOM = 256 * 1024 * 1024;

const vfs: ShareVfs = {
  list: files.list,
  stat: files.stat,
  readBlob: files.readBlob,
  async readFork(path, name) {
    const fork: unknown = await files.readFork(path, name);
    return fork instanceof Blob ? fork : null;
  },
  write: (path, record, opts) => files.write(path, record, opts),
  renameById: (id, to) => files.renameById(id, to),
  removeById: (id) => files.removeById(id),
  statById: (id) => files.statById(id),
  writeById: (id, record, opts) => files.writeById(id, record, opts),
  isWritablePath: (path) => files.isWritablePath(path),
  beginSession: (path) => files.beginSession(path, { app: "smb" }),
  quotaShortfall: (bytes) => files.storageQuotaShortfall(bytes),
  pathFor: (id) => files.pathFor(id),
  keepOld: async (id) => (await files.checkpointById(id)) !== null,
  changes: changeableFolders,
  async freeBytes() {
    const host: { navigator?: { storage?: { estimate?: StorageManager["estimate"] } } } =
      globalThis;
    const estimate = await host.navigator?.storage?.estimate?.().catch(() => undefined);
    if (!estimate?.quota) return null;
    return Math.max(0, estimate.quota - (estimate.usage ?? 0) - QUOTA_HEADROOM);
  },
};

function subnetBroadcast(cidr: string): string {
  try {
    return parseCidr(cidr).broadcast;
  } catch {
    return "10.0.2.255";
  }
}

/** Build and start the live SMB service, registering SmbNeighbors and SmbPeerGateway. */
export async function wireSmb(setStatus: (status: SmbStatus) => void): Promise<SmbService> {
  let lan: SmbLanHooks | null = null;
  let vnetMod: typeof VirtualNetwork | null = null;

  try {
    vnetMod = await import("../../vnet.ts");
    const vnet = vnetMod;
    lan = {
      state() {
        const st = vnet.getStatus();
        const cfg = vnet.getConfig();
        const attached = st.ports.filter((p) => p.attached);
        return {
          enabled: st.enabled,
          guests: attached.length,
          ip: vnet.hostAddress(),
          broadcastIp: subnetBroadcast(cfg.gatewayCidr),
        };
      },
      onChange: (fn) => busOn(vnet.TOPIC_VNET_STATE, fn),
      listenTcp: (port, label, onConn) =>
        registerService({
          port,
          label,
          service: "smb",
          onConnection(rawConn) {
            onConn({ ...connSurface(rawConn), from: rawConn.remote?.address });
          },
        }),
      listenUdp: (port, label, onDatagram) =>
        registerUdpService({
          port,
          label,
          service: "smb",
          onDatagram,
        }),
    };
  } catch (err) {
    console.warn("[smb] virtual network is not available here:", err);
  }

  await getIdentity().catch((err: unknown) => {
    console.warn("[smb] sharing settings did not load:", err);
  });

  let neighbors: SmbNeighbors | null = null;

  const service = new SmbService({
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
          for (const off of offs) off();
        };
      },
    },
    vfs,
    mayServe,
    spawnEngine: async (backend, onCrash) => {
      try {
        return await spawnSmbWorkerEngine(backend, onCrash);
      } catch (err) {
        console.warn("[smb] falling back to in-process engine:", err);
        return createDirectSmbEngine(backend);
      }
    },
    setStatus,
    tell: ({ title, text }) => {
      notify(text, { title, timeout: 0 });
    },
    onBrowserAnnouncement: (ev) => {
      neighbors?.recordAnnouncement(ev);
    },
  });

  if (vnetMod) {
    const vnet = vnetMod;
    neighbors = new SmbNeighbors({
      guestIpv4s: () => {
        const st = vnet.getStatus();
        const ips: string[] = [];
        for (const p of st.ports) {
          if (!p.attached) continue;
          const addrs = vnet.getPortAddrs(p.id) ?? [];
          for (const a of addrs) {
            for (const ip of a.ip4) ips.push(ip);
          }
        }
        return ips;
      },
      selfIp: () => vnet.hostAddress(),
      ownNames: () => service.ownNames(),
      connectTcp: (host, port) => vnet.hostConnect(host, port, "desktop"),
      udpRoundTrip: async (host, port, data, timeoutMs) => {
        const sock = await vnet.hostUdpConnect(host, port, "desktop");
        return await new Promise<Uint8Array | null>((resolve) => {
          let done = false;
          const finish = (val: Uint8Array | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sock.close();
            resolve(val);
          };
          const timer = setTimeout(() => {
            finish(null);
          }, timeoutMs);
          sock.onData = (bytes) => {
            finish(bytes);
          };
          sock.onClose = () => {
            finish(null);
          };
          sock.send(data);
        });
      },
    });
    registerNeighborSource(neighbors);
  }

  const peerGateway = new SmbPeerGateway({
    peers: {
      list: () => getRoster().map((p) => ({ pubkey: p.pubkey, hostname: p.hostname })),
      onChange: (fn) => busOn(TOPIC_ROSTER_CHANGED, fn),
      onShareListChange: (fn) => yfpClient.onShareListChange(fn),
    },
    peerFs: {
      list: (pubkey, path) => yfpClient.list(pubkey, path),
      stat: (pubkey, path) => yfpClient.stat(pubkey, path),
      read: (pubkey, path) => yfpClient.read(pubkey, path),
    },
    selfPubkey: () => getIdentitySync()?.pubkey ?? null,
    hostName: () => hostnameProp.get(),
    onUpdate: () => {
      service.refreshWorkerConfig();
    },
  });
  service.setPeerGateway(peerGateway);

  installDump(() => ({ status: service.status, ownNames: [...service.ownNames()] }));
  service.start();
  // The page may go before the files are due. What a browser still stores
  // then is up to it.
  onPageHide(() => void service.stored());
  return service;
}
