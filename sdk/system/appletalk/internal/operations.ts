// High-level AppleTalk & AFP client operations shared by the AfterTalk app,
// the `aft` Terminal CLI, and YoreFS AFP volume mounting.
//
// Bridges both EtherTalk Phase 2 (via the running AfterTalk station worker)
// and AFP-over-TCP/DSI (via vnet `hostConnect` on TCP port 548).

import { YoreError } from "../../../std/errors.ts";
import { now as clockNow } from "../../../std/time.ts";
import {
  AfpSession,
  discover,
  finderFields,
  serverInfo,
  type AfpEntry,
  type NbpEntity,
  type OpenedVolume,
  type ServerInfo,
  type ServerVolume,
} from "./afp.ts";
import {
  afpToYoreError,
  deleteAfpTree,
  fromAfpSegment,
  listAfpDir,
  loginAfpSession,
  parseAfpTarget,
  readAfpFork,
  resolveAfpParent,
  resolveAfpPath,
  writeAfpDataFork,
  type AfpClientSession,
  type AfpCredentials,
} from "./afp-client.ts";
import { DsiAfpSession, dsiGetServerInfo } from "./dsi.ts";
import { macRomanBytes } from "./names.ts";
import { afpDateToMs, mimeForMacFile } from "./neighbors-source.ts";
import type { AppleTalkService, StationAccess } from "./service.ts";
import {
  ejectAfpMount,
  mountAfpSession,
  type MountedAfpVolume,
} from "../../files/internal/afp-mount.ts";

/** One service discovered via AppleTalk NBP on the virtual LAN. */
export interface AppleTalkServiceEntry {
  readonly object: string;
  readonly type: string;
  readonly zone: string;
  readonly net: number;
  readonly node: number;
  readonly socket: number;
  readonly address: string;
  readonly isSelf: boolean;
}

/** Result of probing an AFP server (FPGetSrvrInfo / DSIGetStatus). */
export interface AppleTalkProbeResult {
  readonly target: string;
  readonly transport: "appletalk" | "dsi";
  readonly address: string;
  readonly serverName: string;
  readonly machineType: string;
  readonly afpVersions: readonly string[];
  readonly uams: readonly string[];
}

/** One AFP volume listed on a server. */
export interface AfpVolumeInfo {
  readonly name: string;
  readonly hasPassword: boolean;
}

/** One file or folder on an AFP volume. */
export interface AfpItemInfo {
  readonly name: string;
  readonly path: string;
  readonly isDir: boolean;
  readonly size: number;
  readonly rsrcSize: number;
  readonly modifiedAt: number | null;
  readonly createdAt: number | null;
  readonly macType: string;
  readonly macCreator: string;
  readonly mime: string;
  readonly offspring: number;
}

/** Options for mounting an AFP volume into YoreFS. */
export interface MountAfpOptions {
  readonly host: string;
  readonly volume: string;
  readonly mountPath?: string | null;
  readonly user?: string;
  readonly password?: string;
  readonly volumePassword?: string;
  readonly readOnly?: boolean;
}

const DEFAULT_DISCOVER_MS = 1200;
const STATION_WAIT_MS = 8000;

/** Ensures vnet (when requested) and the AppleTalk station are up and held. */
export async function acquireLiveStation(
  getService: () => Promise<AppleTalkService>,
  opts: { enableLan?: boolean } = {},
): Promise<{ service: AppleTalkService; station: StationAccess; release: () => void }> {
  const vnet = await import("../../vnet.ts");
  if (!vnet.isEnabled()) {
    if (opts.enableLan === false) {
      throw new YoreError(
        "The virtual network is off. Enable it in TCP/IP settings or AfterTalk.",
        "EOFFLINE",
      );
    }
    await vnet.enable({ persist: false });
  }
  const service = await getService();
  const release = service.acquireHold();
  try {
    const deadline = Date.now() + STATION_WAIT_MS;
    await service.reconcile();
    while (!service.stationAccess()) {
      const st = service.status;
      if (st.state === "unavailable" || st.state === "error") {
        throw new YoreError(st.reason ?? "The AppleTalk station could not start.", "EOFFLINE");
      }
      if (Date.now() >= deadline) {
        throw new YoreError("Timed out waiting for the AppleTalk station to start.", "ETIMEDOUT");
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    const station = service.stationAccess();
    if (!station) throw new YoreError("The AppleTalk station is not running.", "EOFFLINE");
    return { service, station, release };
  } catch (error) {
    release();
    throw error;
  }
}

/** Runs NBP discovery on the virtual LAN. */
export async function discoverServices(
  getService: () => Promise<AppleTalkService>,
  opts: { type?: string; timeoutMs?: number; includeSelf?: boolean; enableLan?: boolean } = {},
): Promise<AppleTalkServiceEntry[]> {
  const { station, release } = await acquireLiveStation(getService, {
    enableLan: opts.enableLan ?? true,
  });
  try {
    const timeoutMs = Math.max(200, Math.min(10_000, opts.timeoutMs ?? DEFAULT_DISCOVER_MS));
    const rawType = opts.type?.trim() || "AFPServer";
    const types =
      rawType === "=" || rawType.toLowerCase() === "all"
        ? ["AFPServer", "Workstation", "LaserWriter"]
        : [rawType];
    const results = await Promise.all(types.map((t) => discover(station, t, timeoutMs)));
    const ownAddr = station.serverAddress();
    const seen = new Set<string>();
    const entries: AppleTalkServiceEntry[] = [];
    for (const batch of results) {
      for (const e of batch) {
        const address = `${String(e.net)}.${String(e.node)}`;
        const key = `${address}:${String(e.socket)}:${e.type}:${e.object}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const isSelf = ownAddr !== null && address === ownAddr;
        if (isSelf && opts.includeSelf === false) continue;
        entries.push({
          object: e.object,
          type: e.type,
          zone: e.zone || "*",
          net: e.net,
          node: e.node,
          socket: e.socket,
          address,
          isSelf,
        });
      }
    }
    return entries.sort(
      (a, b) => a.object.localeCompare(b.object) || a.address.localeCompare(b.address),
    );
  } finally {
    release();
  }
}

async function resolveAppleTalkEntity(
  station: StationAccess,
  target: string,
  timeoutMs = DEFAULT_DISCOVER_MS,
): Promise<{ net: number; node: number; socket: number; name: string }> {
  const parsed = parseAfpTarget(target);
  if (parsed.transport !== "appletalk") {
    throw new Error(`Expected AppleTalk target, got ${target}`);
  }
  if (parsed.kind === "address") {
    if (parsed.socket !== null) {
      return {
        net: parsed.net,
        node: parsed.node,
        socket: parsed.socket,
        name: `${String(parsed.net)}.${String(parsed.node)}`,
      };
    }
    // Look up the AFPServer socket for this net.node
    const found = await discover(station, "AFPServer", timeoutMs);
    const match = found.find((e) => e.net === parsed.net && e.node === parsed.node);
    return {
      net: parsed.net,
      node: parsed.node,
      socket: match?.socket ?? 250,
      name: match?.object ?? `${String(parsed.net)}.${String(parsed.node)}`,
    };
  }

  const wanted = parsed.name.toLowerCase();
  const found: NbpEntity[] = await discover(station, "AFPServer", timeoutMs);
  const exact = found.find((e) => e.object.toLowerCase() === wanted);
  if (exact) {
    return { net: exact.net, node: exact.node, socket: exact.socket, name: exact.object };
  }
  const partial = found.find((e) => e.object.toLowerCase().includes(wanted));
  if (partial) {
    return { net: partial.net, node: partial.node, socket: partial.socket, name: partial.object };
  }
  throw new YoreError(
    `AppleTalk server “${parsed.name}” was not found on the virtual LAN.`,
    "ENOENT",
  );
}

async function connectDsiSocket(host: string, port: number) {
  const vnet = await import("../../vnet.ts");
  if (!vnet.isEnabled()) await vnet.enable({ persist: false });
  return vnet.hostConnect(host, port, "desktop");
}

/** Probes an AppleTalk or AFP-over-TCP/DSI server for its ServerInfo block. */
export async function probeServer(
  getService: () => Promise<AppleTalkService>,
  target: string,
  opts: { timeoutMs?: number } = {},
): Promise<AppleTalkProbeResult> {
  const parsed = parseAfpTarget(target);
  if (parsed.transport === "dsi") {
    const socket = await connectDsiSocket(parsed.host, parsed.port);
    const info: ServerInfo = await dsiGetServerInfo(socket);
    return {
      target,
      transport: "dsi",
      address: `${parsed.host}:${String(parsed.port)}`,
      serverName: info.name || parsed.host,
      machineType: info.machine || "AFP/TCP",
      afpVersions: info.versions,
      uams: info.uams,
    };
  }

  const { station, release } = await acquireLiveStation(getService, { enableLan: true });
  try {
    const resolved = await resolveAppleTalkEntity(station, target, opts.timeoutMs);
    const info = await serverInfo(station, resolved);
    return {
      target,
      transport: "appletalk",
      address: `${String(resolved.net)}.${String(resolved.node)}`,
      serverName: info.name || resolved.name,
      machineType: info.machine || "Macintosh",
      afpVersions: info.versions,
      uams: info.uams,
    };
  } finally {
    release();
  }
}

interface OpenedSessionHandle {
  readonly session: AfpClientSession;
  readonly serverName: string;
  readonly address: string;
  readonly transport: "appletalk" | "dsi";
  readonly close: () => Promise<void>;
}

/** Opens and authenticates an AFP session (EtherTalk or DSI). */
export async function openAfpSession(
  getService: () => Promise<AppleTalkService>,
  target: string,
  creds?: AfpCredentials,
): Promise<OpenedSessionHandle> {
  const parsed = parseAfpTarget(target);
  if (parsed.transport === "dsi") {
    const socket = await connectDsiSocket(parsed.host, parsed.port);
    const session = await DsiAfpSession.open(socket);
    try {
      await loginAfpSession(session, creds);
      return {
        session,
        serverName: session.info.name || parsed.host,
        address: `${parsed.host}:${String(parsed.port)}`,
        transport: "dsi",
        close: () => session.disconnect(),
      };
    } catch (error) {
      await session.disconnect().catch(() => {});
      throw afpToYoreError(error);
    }
  }

  const { station, release } = await acquireLiveStation(getService, { enableLan: true });
  try {
    const resolved = await resolveAppleTalkEntity(station, target);
    const session = await AfpSession.connect(station, resolved);
    try {
      await loginAfpSession(session, creds);
      return {
        session,
        serverName: session.info.name || resolved.name,
        address: `${String(resolved.net)}.${String(resolved.node)}`,
        transport: "appletalk",
        close: async () => {
          await session.disconnect().catch(() => {});
          release();
        },
      };
    } catch (error) {
      await session.disconnect().catch(() => {});
      throw afpToYoreError(error);
    }
  } catch (error) {
    release();
    throw afpToYoreError(error);
  }
}

function volumePasswordBytes(pw?: string): Uint8Array | null {
  if (!pw) return null;
  const bytes = macRomanBytes(pw);
  if (!bytes || bytes.length > 8) {
    throw new YoreError("Volume passwords must be at most 8 Mac Roman characters.", "EINVAL");
  }
  return bytes;
}

function toItemInfo(
  entry: AfpEntry,
  path: string,
  clock: { serverTime: number; localMs: number },
): AfpItemInfo {
  const name = fromAfpSegment(entry.name);
  const { macType, macCreator } = finderFields(entry.finderInfo);
  return {
    name,
    path,
    isDir: entry.dir,
    size: entry.dataLength,
    rsrcSize: entry.rsrcLength,
    modifiedAt: afpDateToMs(entry.modified, clock),
    createdAt: afpDateToMs(entry.created, clock),
    macType: macType.replaceAll("\0", ""),
    macCreator: macCreator.replaceAll("\0", ""),
    mime: entry.dir ? "inode/directory" : mimeForMacFile(name, macType),
    offspring: entry.offspring,
  };
}

async function withOpenedVolume<T>(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volumeName: string,
  creds: AfpCredentials | undefined,
  fn: (ctx: {
    session: AfpClientSession;
    volume: OpenedVolume;
    clock: { serverTime: number; localMs: number };
  }) => Promise<T>,
): Promise<T> {
  const handle = await openAfpSession(getService, target, creds);
  try {
    const vol = await handle.session.openVolume(
      volumeName,
      volumePasswordBytes(creds?.volumePassword),
    );
    const clock = { serverTime: vol.serverTime, localMs: clockNow() };
    try {
      return await fn({ session: handle.session, volume: vol, clock });
    } finally {
      await handle.session.closeVolume(vol.id).catch(() => {});
    }
  } catch (error) {
    throw afpToYoreError(error);
  } finally {
    await handle.close();
  }
}

/** Lists volumes offered by an AFP server. */
export async function listServerVolumes(
  getService: () => Promise<AppleTalkService>,
  target: string,
  creds?: AfpCredentials,
): Promise<AfpVolumeInfo[]> {
  const handle = await openAfpSession(getService, target, creds);
  try {
    const vols: ServerVolume[] = await handle.session.volumes();
    return vols.map((v) => ({ name: v.name, hasPassword: v.hasPassword }));
  } catch (error) {
    throw afpToYoreError(error);
  } finally {
    await handle.close();
  }
}

/** Lists entries in a directory on an AFP volume. */
export async function browseDirectory(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path = "/",
  creds?: AfpCredentials,
): Promise<AfpItemInfo[]> {
  return withOpenedVolume(
    getService,
    target,
    volume,
    creds,
    async ({ session, volume: vol, clock }) => {
      const norm = path.trim() || "/";
      const { entry } = await resolveAfpPath(session, vol.id, norm);
      if (!entry.dir) throw new YoreError(`Not a directory: ${norm}`, "ENOTDIR");
      const items = await listAfpDir(session, vol.id, entry.nodeId);
      const prefix = norm === "/" ? "" : norm.replace(/\/+$/, "");
      return items
        .map((child) => {
          const seg = fromAfpSegment(child.name);
          return toItemInfo(child, `${prefix}/${seg}`, clock);
        })
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
    },
  );
}

/** Stats a single path on an AFP volume. */
export async function statRemotePath(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<AfpItemInfo> {
  return withOpenedVolume(
    getService,
    target,
    volume,
    creds,
    async ({ session, volume: vol, clock }) => {
      const norm = path.trim() || "/";
      const { entry } = await resolveAfpPath(session, vol.id, norm);
      return toItemInfo(entry, norm, clock);
    },
  );
}

/** Reads a remote AFP file's data fork into a Uint8Array. */
export async function readRemoteFile(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<Uint8Array> {
  return withOpenedVolume(getService, target, volume, creds, async ({ session, volume: vol }) => {
    const { parentId, macName, entry } = await resolveAfpPath(session, vol.id, path);
    if (entry.dir) throw new YoreError(`Is a directory: ${path}`, "EISDIR");
    return readAfpFork(session, vol.id, parentId, macName, false);
  });
}

/** Writes bytes to a remote AFP file's data fork (creating it if absent). */
export async function writeRemoteFile(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path: string,
  bytes: Uint8Array,
  creds?: AfpCredentials,
): Promise<void> {
  return withOpenedVolume(getService, target, volume, creds, async ({ session, volume: vol }) => {
    if (vol.readOnly) throw new YoreError(`Volume “${volume}” is read-only.`, "EROFS");
    const { parentId, macName } = await resolveAfpParent(session, vol.id, path);
    await writeAfpDataFork(session, vol.id, parentId, macName, bytes);
  });
}

/** Creates a directory on a remote AFP volume. */
export async function createRemoteDir(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<void> {
  return withOpenedVolume(getService, target, volume, creds, async ({ session, volume: vol }) => {
    if (vol.readOnly) throw new YoreError(`Volume “${volume}” is read-only.`, "EROFS");
    const { parentId, macName } = await resolveAfpParent(session, vol.id, path);
    await session.createDir(vol.id, parentId, macName);
  });
}

/** Removes a file or directory on a remote AFP volume. */
export async function removeRemotePath(
  getService: () => Promise<AppleTalkService>,
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<void> {
  return withOpenedVolume(getService, target, volume, creds, async ({ session, volume: vol }) => {
    if (vol.readOnly) throw new YoreError(`Volume “${volume}” is read-only.`, "EROFS");
    const { parentId, macName, entry } = await resolveAfpPath(session, vol.id, path);
    await deleteAfpTree(session, vol.id, parentId, macName, entry);
  });
}

/** Connects, opens an AFP volume, and mounts it into YoreFS (default `/Volumes/<Volume>`). */
export async function mountAfpVolume(
  getService: () => Promise<AppleTalkService>,
  opts: MountAfpOptions,
): Promise<MountedAfpVolume> {
  const handle = await openAfpSession(getService, opts.host, {
    user: opts.user,
    password: opts.password,
    volumePassword: opts.volumePassword,
  });
  try {
    const vol = await handle.session.openVolume(
      opts.volume,
      volumePasswordBytes(opts.volumePassword),
    );
    try {
      return await mountAfpSession({
        session: handle.session,
        volume: vol,
        server: handle.serverName,
        address: handle.address,
        transport: handle.transport,
        volumeName: opts.volume,
        mountPath: opts.mountPath,
        readOnly: opts.readOnly,
        user: opts.user?.trim() || null,
        onDispose: () => handle.close(),
      });
    } catch (error) {
      await handle.session.closeVolume(vol.id).catch(() => {});
      throw error;
    }
  } catch (error) {
    await handle.close();
    throw afpToYoreError(error);
  }
}

/** Unmounts a mounted AFP volume from YoreFS. */
export function unmountAfpVolume(mountPath: string): Promise<boolean> {
  return ejectAfpMount(mountPath);
}
