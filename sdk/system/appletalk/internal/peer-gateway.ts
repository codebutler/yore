// YoreNet-neighbors-in-Chooser: exposes each online YoreNet peer with shared
// folders as its own AppleShare file server in a classic Mac's Chooser,
// gatewaying AFP calls to yfp:// (sdk/system/neighbors/internal/client.ts).
//
// Each peer runs as a secondary station inside the existing AppleTalk worker
// (./worker.ts) with its own locally-administered MAC (02:79:6f:72:65:10..1f),
// NBP registration (<peer>:AFPServer@*) and read-only VolumeHost. Zero cost
// when no VM is on the LAN or no YoreNet peer is online.
//
// Pure and dependency-injected: tests drive PeerChooserGateway against fake
// peer clients and real aftertalk.wasm stations with no browser or WebRTC.

import type { FileEntry, FileRecord } from "../../files.ts";
import type { StationResponse } from "./client.ts";
import { dbg, engineLogLevel } from "./debug.ts";
import { MAC_NAME_MAX, macNamesFor, toMacName } from "./names.ts";
import { decodeRecord, OP, RecordReader, RecordWriter } from "./records.ts";
import { VolumeHost, volumeSpecs, type VolumeVfs } from "./volumes.ts";

/** Hard cap on simultaneous YoreNet peer AFP stations (bounds wasm memory). */
export const MAX_PEER_STATIONS = 6;
/** Locally-administered MAC prefix shared with STATION_MAC (02:79:6f:72:65:xx). */
const PEER_MAC_PREFIX = [0x02, 0x79, 0x6f, 0x72, 0x65] as const;
const FIRST_PEER_MAC_SLOT = 0x10;
const STOP_TIMEOUT_MS = 1500;

export interface PeerInfo {
  readonly pubkey: string;
  readonly hostname: string;
}

export interface PeerShareFolder {
  readonly name: string;
  readonly path: string;
  readonly type: "folder";
  readonly modifiedAt?: number;
}

export interface PeerFs {
  list(pubkey: string, remotePath: string): Promise<unknown[]>;
  stat(pubkey: string, remotePath: string): Promise<unknown>;
  read(pubkey: string, remotePath: string): Promise<unknown>;
  watchOpen(pubkey: string, path: string): void;
  watchClose(pubkey: string, path: string): Promise<void> | void;
}

/** Secondary-station control surface exposed by the running AppleTalk worker. */
export interface PeerStationHost {
  openPeer(
    station: string,
    mac: readonly number[],
    logLevel: number,
    onVolumeCall: (record: Uint8Array) => void,
  ): Promise<void>;
  closePeer(station: string): void;
  requestStation(station: string, op: number, payload?: Uint8Array): Promise<StationResponse>;
  volumeReplyStation(station: string, record: Uint8Array): void;
}

export interface PeerGatewayDeps {
  peers: {
    list(): readonly PeerInfo[];
    onChange(fn: () => void): () => void;
    onShareListChange(fn: (pubkey: string) => void): () => void;
  };
  peerFs: PeerFs;
  /** This desktop's own pubkey (excluded: Yore already serves itself). */
  selfPubkey(): string | null;
  /** This desktop's own Chooser server name (avoided when naming peers). */
  hostName(): string;
  logLevel?: () => number;
  maxPeers?: number;
}

export interface ActivePeerServer {
  readonly pubkey: string;
  readonly serverName: string;
  readonly address: string | null;
  readonly volumes: readonly string[];
}

interface RemoteRecord {
  name?: unknown;
  type?: unknown;
  path?: unknown;
  size?: unknown;
  modifiedAt?: unknown;
  createdAt?: unknown;
  body?: unknown;
  blob?: unknown;
  macType?: unknown;
  macCreator?: unknown;
  finderFlags?: unknown;
  forks?: unknown;
  hidden?: unknown;
}

/** Converts a YoreNet KIND_READ payload into a Blob of file bytes. */
export function peerRecordToBlob(record: unknown): Blob {
  if (!record || typeof record !== "object") return new Blob([]);
  const r = record as RemoteRecord;
  if (r.blob instanceof Blob) return r.blob;
  if (r.blob instanceof Uint8Array) return new Blob([r.blob.slice()]);
  if (typeof r.body === "string") {
    const dataUrl = /^data:([^;,]*);base64,(.*)$/s.exec(r.body);
    if (dataUrl) {
      try {
        const binary = atob(dataUrl[2] ?? "");
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: dataUrl[1] || "application/octet-stream" });
      } catch {
        /* fall through to plain UTF-8 */
      }
    }
    return new Blob([r.body], { type: "text/plain" });
  }
  return new Blob([]);
}

function isShareFolder(value: unknown): value is PeerShareFolder {
  if (!value || typeof value !== "object") return false;
  const r = value as RemoteRecord;
  return r.type === "folder" && typeof r.path === "string" && typeof r.name === "string";
}

function normalizeRemote(path: string): string {
  if (!path || path === "/") return "/";
  return path.startsWith("/") ? path : "/" + path;
}

/** Adapts one remote YoreNet peer's `yfp://` client into a read-only VolumeVfs
 *  that VolumeHost can serve over AFP. */
export function createPeerVolumeVfs(
  pubkey: string,
  peerFs: PeerFs,
  shares: readonly PeerShareFolder[],
): VolumeVfs {
  const prefix = `yfp:${pubkey}:`;
  const idFor = (remotePath: string) => prefix + normalizeRemote(remotePath);
  const pathFromId = (id: string): string | null =>
    id.startsWith(prefix) ? id.slice(prefix.length) : null;
  const shareByPath = new Map(shares.map((s) => [normalizeRemote(s.path), s]));

  const shape = (raw: unknown, fallbackPath?: string): FileEntry | null => {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as RemoteRecord;
    const remotePath =
      typeof r.path === "string" && r.path
        ? normalizeRemote(r.path)
        : fallbackPath
          ? normalizeRemote(fallbackPath)
          : null;
    if (!remotePath) return null;
    const name =
      typeof r.name === "string" && r.name
        ? r.name
        : remotePath.slice(remotePath.lastIndexOf("/") + 1);
    const parent = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
    const out: FileEntry = {
      id: idFor(remotePath),
      name,
      path: remotePath,
      parent,
      type: typeof r.type === "string" ? r.type : "file",
      ...(typeof r.size === "number" ? { size: r.size } : {}),
      ...(typeof r.modifiedAt === "number" ? { modifiedAt: r.modifiedAt } : {}),
      ...(typeof r.createdAt === "number" ? { createdAt: r.createdAt } : {}),
      ...(typeof r.body === "string" ? { body: r.body } : {}),
      ...(typeof r.macType === "string" ? { macType: r.macType } : {}),
      ...(typeof r.macCreator === "string" ? { macCreator: r.macCreator } : {}),
      ...(typeof r.finderFlags === "number" ? { finderFlags: r.finderFlags } : {}),
      ...(r.hidden ? { hidden: true } : {}),
    };
    return out;
  };

  const readOnly = (): never => {
    const err = new Error("EROFS: YoreNet neighbor volumes are read-only in Chooser") as Error & {
      code: string;
    };
    err.code = "EROFS";
    throw err;
  };

  return {
    async list(path) {
      const remote = normalizeRemote(path);
      const items = await peerFs.list(pubkey, remote);
      const out: FileEntry[] = [];
      for (const item of items) {
        const rec = item && typeof item === "object" ? (item as RemoteRecord) : null;
        const name = typeof rec?.name === "string" ? rec.name : "";
        const fallback = name ? (remote === "/" ? `/${name}` : `${remote}/${name}`) : undefined;
        const shaped = shape(item, fallback);
        if (shaped) out.push(shaped);
      }
      return out;
    },
    async stat(path) {
      const remote = normalizeRemote(path);
      const share = shareByPath.get(remote);
      if (share) {
        return {
          id: idFor(remote),
          name: share.name,
          path: remote,
          parent: remote.slice(0, remote.lastIndexOf("/")) || "/",
          type: "folder",
          modifiedAt: share.modifiedAt ?? 0,
        };
      }
      const raw = await peerFs.stat(pubkey, remote);
      return shape(raw, remote);
    },
    async readBlob(path) {
      const raw = await peerFs.read(pubkey, normalizeRemote(path));
      return peerRecordToBlob(raw);
    },
    async readFork(path, name) {
      const raw = await peerFs.read(pubkey, normalizeRemote(path));
      if (!raw || typeof raw !== "object") return null;
      const forks = (raw as RemoteRecord).forks;
      if (!forks || typeof forks !== "object") return null;
      const val = (forks as Record<string, unknown>)[name];
      if (val instanceof Blob) return val;
      if (val instanceof Uint8Array) return new Blob([val.slice()]);
      return null;
    },
    write: () => Promise.reject(new Error("EROFS")),
    patch: () => Promise.reject(new Error("EROFS")),
    renameById: () => Promise.reject(new Error("EROFS")),
    removeById: () => Promise.reject(new Error("EROFS")),
    async statById(id) {
      const remote = pathFromId(id);
      return remote ? this.stat(remote) : null;
    },
    writeById: (_id: string, _record: FileRecord) => Promise.resolve(readOnly()),
    patchById: (_id: string, _fields: FileRecord) => Promise.resolve(readOnly()),
    isWritablePath: () => false,
    beginSession: () => Promise.resolve({ id: "ro", end: () => Promise.resolve() }),
    pathFor(id) {
      return Promise.resolve(pathFromId(id));
    },
  };
}

interface RunningPeer {
  readonly pubkey: string;
  readonly stationId: string;
  readonly slot: number;
  readonly key: string;
  readonly serverName: string;
  readonly volumes: readonly string[];
  readonly host: VolumeHost;
  address: string | null;
  dead: boolean;
}

/** Manages one secondary AFP server station per online YoreNet peer with shares. */
export class PeerChooserGateway {
  readonly #deps: PeerGatewayDeps;
  readonly #maxPeers: number;
  #stationHost: PeerStationHost | null = null;
  readonly #running = new Map<string, RunningPeer>();
  readonly #watched = new Set<string>();
  readonly #usedSlots = new Set<number>();
  #unsubs: (() => void)[] = [];
  #queue: Promise<void> = Promise.resolve();
  #generation = 0;

  constructor(deps: PeerGatewayDeps) {
    this.#deps = deps;
    this.#maxPeers = deps.maxPeers ?? MAX_PEER_STATIONS;
  }

  /** AppleTalk addresses ("net.node") of all active peer-proxy stations, so
   *  Yore's own Neighbors client ignores them during NBP discovery. */
  ownAddresses(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const peer of this.#running.values()) if (peer.address) out.add(peer.address);
    return out;
  }

  /** Snapshot of active YoreNet peer servers for diagnostics and tests. */
  activePeers(): readonly ActivePeerServer[] {
    return [...this.#running.values()].map((p) => ({
      pubkey: p.pubkey,
      serverName: p.serverName,
      address: p.address,
      volumes: p.volumes,
    }));
  }

  up(host: PeerStationHost): void {
    this.down();
    this.#stationHost = host;
    const offPeers = this.#deps.peers.onChange(() => {
      this.#scheduleReconcile();
    });
    const offShares = this.#deps.peers.onShareListChange(() => {
      this.#scheduleReconcile();
    });
    this.#unsubs = [offPeers, offShares];
    this.#scheduleReconcile();
  }

  async stopping(lanUp: boolean): Promise<void> {
    const host = this.#stationHost;
    this.#clearSubs();
    this.#generation++;
    const run = this.#queue.then(async () => {
      const peers = [...this.#running.values()];
      this.#running.clear();
      await Promise.allSettled(peers.map((p) => this.#stopPeer(host, p, lanUp)));
      this.#unwatchAll();
      this.#usedSlots.clear();
      this.#stationHost = null;
    });
    this.#queue = run.catch(() => {});
    await run;
  }

  down(): void {
    this.#clearSubs();
    this.#generation++;
    for (const peer of this.#running.values()) {
      peer.dead = true;
      void peer.host.close();
    }
    this.#running.clear();
    this.#unwatchAll();
    this.#usedSlots.clear();
    this.#stationHost = null;
  }

  /** Waits until any in-flight reconciliation settles (for tests). */
  settled(): Promise<void> {
    return this.#queue;
  }

  #clearSubs(): void {
    for (const off of this.#unsubs.splice(0)) off();
  }

  #unwatchAll(): void {
    for (const pubkey of this.#watched) {
      try {
        void this.#deps.peerFs.watchClose(pubkey, "/");
      } catch {
        /* best effort */
      }
    }
    this.#watched.clear();
  }

  #scheduleReconcile(): void {
    const gen = this.#generation;
    this.#queue = this.#queue
      .then(() => {
        if (gen !== this.#generation || !this.#stationHost) return;
        return this.#reconcile(gen);
      })
      .catch((error: unknown) => {
        dbg("peer-gateway reconcile failed", String(error));
      });
  }

  #allocSlot(): number | null {
    for (let i = 0; i < 16; i++) {
      const slot = FIRST_PEER_MAC_SLOT + i;
      if (!this.#usedSlots.has(slot)) {
        this.#usedSlots.add(slot);
        return slot;
      }
    }
    return null;
  }

  async #reconcile(gen: number): Promise<void> {
    const host = this.#stationHost;
    if (!host) return;
    const self = this.#deps.selfPubkey();
    const candidates = this.#deps.peers
      .list()
      .filter((p) => p.pubkey && p.pubkey !== self)
      .slice(0, this.#maxPeers);

    const wanted = new Map(candidates.map((p) => [p.pubkey, p]));

    // Stop stations for peers that left the roster.
    for (const [pubkey, running] of [...this.#running]) {
      if (!wanted.has(pubkey)) {
        this.#running.delete(pubkey);
        await this.#stopPeer(host, running, true);
        if (this.#watched.delete(pubkey)) {
          try {
            void this.#deps.peerFs.watchClose(pubkey, "/");
          } catch {
            /* best effort */
          }
        }
      }
    }
    if (gen !== this.#generation || !this.#stationHost) return;

    // Assign collision-free Chooser server names against Yore's own computer name.
    const ownName = toMacName(this.#deps.hostName() || "Yore", MAC_NAME_MAX);
    const names = macNamesFor([ownName, ...candidates.map((c) => c.hostname || "Yore")], MAC_NAME_MAX);

    for (let i = 0; i < candidates.length; i++) {
      if (gen !== this.#generation || !this.#stationHost) return;
      const peer = candidates[i];
      if (!peer) continue;
      const serverName = names[i + 1] ?? toMacName(peer.hostname || "Yore", MAC_NAME_MAX);

      // Watch "/" and list the peer's shared folders.
      if (!this.#watched.has(peer.pubkey)) {
        this.#deps.peerFs.watchOpen(peer.pubkey, "/");
        this.#watched.add(peer.pubkey);
      }
      let shares: PeerShareFolder[];
      try {
        shares = (await this.#deps.peerFs.list(peer.pubkey, "/")).filter(isShareFolder);
      } catch (error) {
        dbg("peer-gateway list failed", peer.hostname, String(error));
        // If a running peer is no longer reachable, tear down its Chooser server.
        const prev = this.#running.get(peer.pubkey);
        if (prev) {
          this.#running.delete(peer.pubkey);
          await this.#stopPeer(host, prev, true);
        }
        continue;
      }
      if (gen !== this.#generation || !this.#stationHost) return;

      if (!shares.length) {
        const prev = this.#running.get(peer.pubkey);
        if (prev) {
          this.#running.delete(peer.pubkey);
          await this.#stopPeer(host, prev, true);
        }
        continue;
      }

      const volumes = volumeSpecs(
        shares.map((s) => normalizeRemote(s.path)),
        () => false,
        "",
      );
      const key = JSON.stringify([serverName, volumes.map((v) => [v.name, v.path])]);
      const existing = this.#running.get(peer.pubkey);
      if (existing && existing.key === key) continue;

      if (existing) {
        this.#running.delete(peer.pubkey);
        await this.#stopPeer(host, existing, true);
      }
      if (gen !== this.#generation || !this.#stationHost) return;

      await this.#startPeer(host, peer, serverName, shares, volumes, key);
    }
  }

  async #startPeer(
    host: PeerStationHost,
    peer: PeerInfo,
    serverName: string,
    shares: readonly PeerShareFolder[],
    volumes: ReturnType<typeof volumeSpecs>,
    key: string,
  ): Promise<void> {
    const slot = this.#allocSlot();
    if (slot === null) return;
    const stationId = `peer:${peer.pubkey.slice(0, 12)}:${String(slot)}`;
    const mac = [...PEER_MAC_PREFIX, slot];
    const vfs = createPeerVolumeVfs(peer.pubkey, this.#deps.peerFs, shares);
    const sharePaths = new Set(shares.map((s) => normalizeRemote(s.path)));
    const volumeHost = new VolumeHost({
      vfs,
      volumes,
      log: (line) => {
        dbg("peer-volume", serverName, line);
      },
      warn: (line) => {
        console.warn(`[appletalk] peer ${serverName}:`, line);
      },
      isShared: (path) => sharePaths.has(normalizeRemote(path)),
    });
    const running: RunningPeer = {
      pubkey: peer.pubkey,
      stationId,
      slot,
      key,
      serverName,
      volumes: volumes.map((v) => v.name),
      host: volumeHost,
      address: null,
      dead: false,
    };
    const logLevel = this.#deps.logLevel?.() ?? engineLogLevel();
    try {
      await host.openPeer(stationId, mac, logLevel, (record) => {
        if (running.dead) return;
        const call = decodeRecord(record);
        void volumeHost.handle(call).then((reply) => {
          if (!running.dead) host.volumeReplyStation(stationId, reply);
        });
      });
      const payload = VolumeHost.encodeServerStart(serverName, volumes);
      const response = await host.requestStation(stationId, OP.serverStart, payload);
      if (response.status !== 0) {
        throw new Error(
          `peer serverStart failed (${String(response.status)}: ${new TextDecoder().decode(response.payload)})`,
        );
      }
      const r = new RecordReader(response.payload);
      const network = r.u16();
      const node = r.u8();
      running.address = `${String(network)}.${String(node)}`;
      this.#running.set(peer.pubkey, running);
      dbg(
        "peer-gateway serving",
        serverName,
        running.address,
        volumes.map((v) => v.name),
      );
    } catch (error) {
      running.dead = true;
      host.closePeer(stationId);
      await volumeHost.close();
      this.#usedSlots.delete(slot);
      dbg("peer-gateway start failed", serverName, String(error));
    }
  }

  async #stopPeer(host: PeerStationHost | null, peer: RunningPeer, lanUp: boolean): Promise<void> {
    if (peer.dead) return;
    peer.dead = true;
    try {
      if (host && lanUp) {
        const stopPayload = new RecordWriter().u32(0).str("").done();
        await peer.host.stopping(
          () => host.requestStation(peer.stationId, OP.serverStop, stopPayload),
          500,
          STOP_TIMEOUT_MS,
          0,
        );
      }
    } catch {
      /* best effort */
    }
    await peer.host.close();
    host?.closePeer(peer.stationId);
    this.#usedSlots.delete(peer.slot);
    dbg("peer-gateway stopped", peer.serverName);
  }
}
