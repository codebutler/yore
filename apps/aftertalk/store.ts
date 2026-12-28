// apps/aftertalk/store.ts — Reactive state and domain operations for AfterTalk.
// Pure & headless-importable (unit-tested in store.test.ts with injected ops).

import { computed, signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type {
  AfpCredentials,
  AfpItemInfo,
  AfpVolumeInfo,
  AppleTalkProbeResult,
  AppleTalkServiceEntry,
  AppleTalkStatus,
  MountAfpOptions,
  MountedAfpVolume,
} from "../../sdk/system/appletalk.ts";

export type ServiceFilter = "AFPServer" | "Workstation" | "all";
export type MainMode = "chooser" | "sharing";

/** A selectable server target (discovered over NBP or added by address). */
export interface ServerTarget {
  readonly id: string;
  readonly label: string;
  readonly target: string;
  readonly address: string;
  readonly type: string;
  readonly zone: string;
  readonly transport: "appletalk" | "dsi";
  readonly isSelf: boolean;
}

/** Injectable service operations so store logic is tested headless. */
export interface AfterTalkOps {
  acquireStation(): Promise<{ release(): void }>;
  discover(opts: { type?: string; includeSelf?: boolean }): Promise<AppleTalkServiceEntry[]>;
  probe(target: string): Promise<AppleTalkProbeResult>;
  listVolumes(target: string, creds?: AfpCredentials): Promise<AfpVolumeInfo[]>;
  browseDir(
    target: string,
    volume: string,
    path: string,
    creds?: AfpCredentials,
  ): Promise<AfpItemInfo[]>;
  readFile(
    target: string,
    volume: string,
    path: string,
    creds?: AfpCredentials,
  ): Promise<Uint8Array>;
  writeFile(
    target: string,
    volume: string,
    path: string,
    bytes: Uint8Array,
    creds?: AfpCredentials,
  ): Promise<void>;
  mkdir(target: string, volume: string, path: string, creds?: AfpCredentials): Promise<void>;
  remove(target: string, volume: string, path: string, creds?: AfpCredentials): Promise<void>;
  mount(opts: MountAfpOptions): Promise<MountedAfpVolume>;
  unmount(mountPath: string): Promise<boolean>;
  readVfsBytes(path: string): Promise<Uint8Array>;
  writeVfsBytes(path: string, bytes: Uint8Array): Promise<void>;
  openInFiler(path: string): Promise<void>;
  getStatus(): AppleTalkStatus;
  onStatus(fn: (status: AppleTalkStatus) => void): () => void;
  getMounts(): readonly MountedAfpVolume[];
  onMounts(fn: (mounts: readonly MountedAfpVolume[]) => void): () => void;
  getFileSharing(): boolean;
  onFileSharing(fn: (on: boolean) => void): () => void;
  setFileSharing(on: boolean): Promise<boolean>;
  getSharedFolders(): readonly string[];
  onSharedFolders(fn: (folders: readonly string[]) => void): () => void;
  shareFolder(path: string): Promise<string>;
  unshareFolder(path: string): Promise<void>;
  isLanEnabled(): boolean;
  enableLan(): Promise<void>;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function parentDirPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash);
}

export function joinRemotePath(dir: string, name: string): string {
  const base = dir === "/" ? "" : dir.replace(/\/+$/, "");
  const leaf = name.replace(/^\/+/, "");
  return `${base}/${leaf}`;
}

export function serverTargetFromDiscovery(entry: AppleTalkServiceEntry): ServerTarget {
  return {
    id: `atalk:${entry.address}:${String(entry.socket)}:${entry.type}`,
    label: entry.object,
    target: `${entry.address}:${String(entry.socket)}`,
    address: entry.address,
    type: entry.type,
    zone: entry.zone,
    transport: "appletalk",
    isSelf: entry.isSelf,
  };
}

export interface AfterTalkStore {
  readonly mode: ReadSignal<MainMode>;
  readonly serviceFilter: ReadSignal<ServiceFilter>;
  readonly scanning: ReadSignal<boolean>;
  readonly busy: ReadSignal<boolean>;
  readonly notice: ReadSignal<string>;
  readonly error: ReadSignal<string | null>;
  readonly status: ReadSignal<AppleTalkStatus>;
  readonly lanEnabled: ReadSignal<boolean>;
  readonly mounts: ReadSignal<readonly MountedAfpVolume[]>;
  readonly fileSharing: ReadSignal<boolean>;
  readonly sharedFolders: ReadSignal<readonly string[]>;
  readonly servers: ReadSignal<readonly ServerTarget[]>;
  readonly selectedServerId: ReadSignal<string | null>;
  readonly selectedServer: ReadSignal<ServerTarget | null>;
  readonly probeInfo: ReadSignal<AppleTalkProbeResult | null>;
  readonly volumes: ReadSignal<readonly AfpVolumeInfo[]>;
  readonly selectedVolume: ReadSignal<string | null>;
  readonly currentPath: ReadSignal<string>;
  readonly entries: ReadSignal<readonly AfpItemInfo[]>;
  readonly selectedEntryPath: ReadSignal<string | null>;
  readonly selectedEntry: ReadSignal<AfpItemInfo | null>;
  readonly activeMountForSelectedVolume: ReadSignal<MountedAfpVolume | null>;
  readonly credentialsLabel: ReadSignal<string>;

  activate(): Promise<void>;
  dispose(): void;
  setMode(mode: MainMode): void;
  setServiceFilter(filter: ServiceFilter): void;
  scan(): Promise<void>;
  selectServer(id: string, creds?: AfpCredentials): Promise<void>;
  connectAddress(target: string, creds?: AfpCredentials): Promise<void>;
  setCredentials(creds: AfpCredentials | undefined): Promise<void>;
  selectVolume(volume: string): Promise<void>;
  navigateTo(path: string): Promise<void>;
  navigateUp(): Promise<void>;
  refreshDirectory(): Promise<void>;
  selectEntry(path: string | null): void;
  mountSelectedVolume(opts?: {
    readOnly?: boolean;
    volumePassword?: string;
  }): Promise<MountedAfpVolume | null>;
  mountVolumeByName(
    volumeName: string,
    opts?: { readOnly?: boolean; volumePassword?: string },
  ): Promise<MountedAfpVolume | null>;
  ejectMount(mountPath: string): Promise<void>;
  openMountedPath(mountPath: string): Promise<void>;
  createFolder(name: string): Promise<void>;
  uploadFile(localPath: string, remoteName: string): Promise<void>;
  downloadEntry(entry: AfpItemInfo, destPath: string): Promise<void>;
  deleteEntry(entry: AfpItemInfo): Promise<void>;
  toggleFileSharing(on: boolean): Promise<void>;
  addSharedFolder(path: string): Promise<void>;
  removeSharedFolder(path: string): Promise<void>;
  turnOnLan(): Promise<void>;
}

export function createAfterTalkStore(ops: AfterTalkOps): AfterTalkStore {
  const mode = signal<MainMode>("chooser");
  const serviceFilter = signal<ServiceFilter>("AFPServer");
  const scanning = signal(false);
  const busy = signal(false);
  const notice = signal("Ready");
  const error = signal<string | null>(null);
  const status = signal<AppleTalkStatus>(ops.getStatus());
  const lanEnabled = signal<boolean>(ops.isLanEnabled());
  const mounts = signal<readonly MountedAfpVolume[]>(ops.getMounts());
  const fileSharing = signal<boolean>(ops.getFileSharing());
  const sharedFolders = signal<readonly string[]>(ops.getSharedFolders());
  const discovered = signal<readonly ServerTarget[]>([]);
  const manualServers = signal<readonly ServerTarget[]>([]);
  const selectedServerId = signal<string | null>(null);
  const probeInfo = signal<AppleTalkProbeResult | null>(null);
  const volumes = signal<readonly AfpVolumeInfo[]>([]);
  const selectedVolume = signal<string | null>(null);
  const currentPath = signal<string>("/");
  const entries = signal<readonly AfpItemInfo[]>([]);
  const selectedEntryPath = signal<string | null>(null);
  const credsByServer = new Map<string, AfpCredentials>();
  const credsVersion = signal(0);

  let stationHold: { release(): void } | null = null;
  let disposed = false;

  const unsubs: (() => void)[] = [
    ops.onStatus((next) => {
      status.set(next);
      lanEnabled.set(ops.isLanEnabled());
    }),
    ops.onMounts((next) => {
      mounts.set(next);
    }),
    ops.onFileSharing((on) => {
      fileSharing.set(on);
    }),
    ops.onSharedFolders((list) => {
      sharedFolders.set(list);
    }),
  ];

  const servers = computed<readonly ServerTarget[]>(() => {
    const combined: ServerTarget[] = [...discovered.get()];
    const ids = new Set(combined.map((s) => s.id));
    for (const m of manualServers.get()) {
      if (!ids.has(m.id)) combined.push(m);
    }
    return combined;
  });

  const selectedServer = computed<ServerTarget | null>(() => {
    const id = selectedServerId.get();
    if (!id) return null;
    return servers.get().find((s) => s.id === id) ?? null;
  });

  const selectedEntry = computed<AfpItemInfo | null>(() => {
    const path = selectedEntryPath.get();
    if (!path) return null;
    return entries.get().find((e) => e.path === path) ?? null;
  });

  const activeMountForSelectedVolume = computed<MountedAfpVolume | null>(() => {
    const srv = selectedServer.get();
    const vol = selectedVolume.get();
    if (!srv || !vol) return null;
    return (
      mounts
        .get()
        .find(
          (m) =>
            m.volume === vol &&
            (m.address === srv.address || m.server.toLowerCase() === srv.label.toLowerCase()),
        ) ?? null
    );
  });

  const credentialsLabel = computed<string>(() => {
    credsVersion.get();
    const srv = selectedServer.get();
    if (!srv) return "Guest";
    const c = credsByServer.get(srv.id);
    return c?.user ? `User: ${c.user}` : "Guest";
  });

  function currentCreds(): AfpCredentials | undefined {
    const srv = selectedServer.get();
    return srv ? credsByServer.get(srv.id) : undefined;
  }

  function setError(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    error.set(msg);
    notice.set(msg);
  }

  async function ensureHold(): Promise<void> {
    if (stationHold || disposed) return;
    stationHold = await ops.acquireStation();
    lanEnabled.set(ops.isLanEnabled());
    status.set(ops.getStatus());
  }

  async function scan(): Promise<void> {
    if (scanning.get()) return;
    scanning.set(true);
    error.set(null);
    notice.set("Scanning AppleTalk network…");
    try {
      await ensureHold();
      const found = await ops.discover({ type: serviceFilter.get(), includeSelf: true });
      const list = found.map(serverTargetFromDiscovery);
      discovered.set(list);
      notice.set(
        list.length === 0
          ? "No AppleTalk services found on the virtual LAN."
          : `Found ${String(list.length)} AppleTalk service${list.length === 1 ? "" : "s"}.`,
      );
      if (!selectedServerId.get() && list.length > 0 && mode.get() === "chooser") {
        const firstAfp = list.find((s) => s.type === "AFPServer") ?? list[0];
        if (firstAfp) await selectServer(firstAfp.id);
      }
    } catch (err) {
      setError(err);
    } finally {
      scanning.set(false);
    }
  }

  async function activate(): Promise<void> {
    if (disposed) return;
    try {
      await ensureHold();
      await scan();
    } catch (err) {
      setError(err);
    }
  }

  async function loadServerDetails(srv: ServerTarget, creds?: AfpCredentials): Promise<void> {
    busy.set(true);
    error.set(null);
    probeInfo.set(null);
    volumes.set([]);
    selectedVolume.set(null);
    currentPath.set("/");
    entries.set([]);
    selectedEntryPath.set(null);
    notice.set(`Connecting to ${srv.label}…`);
    try {
      const info = await ops.probe(srv.target);
      if (selectedServerId.get() !== srv.id) return;
      probeInfo.set(info);
      if (srv.type === "AFPServer" || srv.transport === "dsi") {
        const vols = await ops.listVolumes(srv.target, creds);
        if (selectedServerId.get() !== srv.id) return;
        volumes.set(vols);
        notice.set(
          `${info.serverName} — ${String(vols.length)} volume${vols.length === 1 ? "" : "s"} available.`,
        );
        const firstOpen = vols.find((v) => !v.hasPassword) ?? vols[0];
        if (firstOpen && !firstOpen.hasPassword) {
          await selectVolume(firstOpen.name);
        }
      } else {
        notice.set(`${info.serverName} (${srv.type})`);
      }
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function selectServer(id: string, creds?: AfpCredentials): Promise<void> {
    mode.set("chooser");
    selectedServerId.set(id);
    if (creds) {
      credsByServer.set(id, creds);
      credsVersion.set(credsVersion.get() + 1);
    }
    const srv = servers.get().find((s) => s.id === id);
    if (!srv) return;
    await loadServerDetails(srv, credsByServer.get(id));
  }

  async function connectAddress(target: string, creds?: AfpCredentials): Promise<void> {
    const clean = target.trim();
    if (!clean) return;
    busy.set(true);
    error.set(null);
    notice.set(`Probing ${clean}…`);
    try {
      const info = await ops.probe(clean);
      const id = `manual:${info.transport}:${info.address}`;
      const next: ServerTarget = {
        id,
        label: info.serverName || clean,
        target: clean,
        address: info.address,
        type: "AFPServer",
        zone: info.transport === "dsi" ? "TCP/IP" : "*",
        transport: info.transport,
        isSelf: false,
      };
      manualServers.set([...manualServers.get().filter((s) => s.id !== id), next]);
      if (creds) {
        credsByServer.set(id, creds);
        credsVersion.set(credsVersion.get() + 1);
      }
      await selectServer(id, credsByServer.get(id));
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function setCredentials(creds: AfpCredentials | undefined): Promise<void> {
    const srv = selectedServer.get();
    if (!srv) return;
    if (creds) credsByServer.set(srv.id, creds);
    else credsByServer.delete(srv.id);
    credsVersion.set(credsVersion.get() + 1);
    await loadServerDetails(srv, creds);
  }

  async function loadDirectory(volume: string, path: string): Promise<void> {
    const srv = selectedServer.get();
    if (!srv) return;
    busy.set(true);
    error.set(null);
    try {
      const items = await ops.browseDir(srv.target, volume, path, currentCreds());
      if (selectedServerId.get() !== srv.id || selectedVolume.get() !== volume) return;
      currentPath.set(path);
      entries.set(items);
      selectedEntryPath.set(null);
      notice.set(
        `${volume}:${path} (${String(items.length)} item${items.length === 1 ? "" : "s"})`,
      );
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function selectVolume(volume: string): Promise<void> {
    selectedVolume.set(volume);
    currentPath.set("/");
    entries.set([]);
    selectedEntryPath.set(null);
    await loadDirectory(volume, "/");
  }

  async function navigateTo(path: string): Promise<void> {
    const vol = selectedVolume.get();
    if (!vol) return;
    await loadDirectory(vol, path);
  }

  async function navigateUp(): Promise<void> {
    const cur = currentPath.get();
    if (cur === "/") return;
    await navigateTo(parentDirPath(cur));
  }

  async function refreshDirectory(): Promise<void> {
    const vol = selectedVolume.get();
    if (!vol) return;
    await loadDirectory(vol, currentPath.get());
  }

  async function mountVolumeByName(
    volumeName: string,
    opts: { readOnly?: boolean; volumePassword?: string } = {},
  ): Promise<MountedAfpVolume | null> {
    const srv = selectedServer.get();
    if (!srv) return null;
    busy.set(true);
    error.set(null);
    notice.set(`Mounting ${volumeName}…`);
    try {
      const creds = currentCreds();
      const mounted = await ops.mount({
        host: srv.target,
        volume: volumeName,
        user: creds?.user,
        password: creds?.password,
        volumePassword: opts.volumePassword ?? creds?.volumePassword,
        readOnly: opts.readOnly,
      });
      mounts.set(ops.getMounts());
      notice.set(`Mounted ${volumeName} at ${mounted.path}`);
      return mounted;
    } catch (err) {
      setError(err);
      return null;
    } finally {
      busy.set(false);
    }
  }

  async function mountSelectedVolume(
    opts: { readOnly?: boolean; volumePassword?: string } = {},
  ): Promise<MountedAfpVolume | null> {
    const vol = selectedVolume.get();
    if (!vol) return null;
    return mountVolumeByName(vol, opts);
  }

  async function ejectMount(mountPath: string): Promise<void> {
    busy.set(true);
    error.set(null);
    try {
      const ok = await ops.unmount(mountPath);
      mounts.set(ops.getMounts());
      notice.set(ok ? `Ejected ${mountPath}` : `Could not eject ${mountPath}`);
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function openMountedPath(mountPath: string): Promise<void> {
    try {
      await ops.openInFiler(mountPath);
    } catch (err) {
      setError(err);
    }
  }

  async function createFolder(name: string): Promise<void> {
    const srv = selectedServer.get();
    const vol = selectedVolume.get();
    const clean = name.trim();
    if (!srv || !vol || !clean) return;
    busy.set(true);
    error.set(null);
    try {
      const remotePath = joinRemotePath(currentPath.get(), clean);
      await ops.mkdir(srv.target, vol, remotePath, currentCreds());
      notice.set(`Created folder ${clean}`);
      await loadDirectory(vol, currentPath.get());
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function uploadFile(localPath: string, remoteName: string): Promise<void> {
    const srv = selectedServer.get();
    const vol = selectedVolume.get();
    if (!srv || !vol) return;
    busy.set(true);
    error.set(null);
    try {
      const bytes = await ops.readVfsBytes(localPath);
      const remotePath = joinRemotePath(currentPath.get(), remoteName);
      await ops.writeFile(srv.target, vol, remotePath, bytes, currentCreds());
      notice.set(`Uploaded ${remoteName} (${formatFileSize(bytes.length)})`);
      await loadDirectory(vol, currentPath.get());
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function downloadEntry(entry: AfpItemInfo, destPath: string): Promise<void> {
    const srv = selectedServer.get();
    const vol = selectedVolume.get();
    if (!srv || !vol || entry.isDir) return;
    busy.set(true);
    error.set(null);
    try {
      const bytes = await ops.readFile(srv.target, vol, entry.path, currentCreds());
      await ops.writeVfsBytes(destPath, bytes);
      notice.set(`Saved ${entry.name} to ${destPath}`);
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function deleteEntry(entry: AfpItemInfo): Promise<void> {
    const srv = selectedServer.get();
    const vol = selectedVolume.get();
    if (!srv || !vol) return;
    busy.set(true);
    error.set(null);
    try {
      await ops.remove(srv.target, vol, entry.path, currentCreds());
      notice.set(`Deleted ${entry.name}`);
      await loadDirectory(vol, currentPath.get());
    } catch (err) {
      setError(err);
    } finally {
      busy.set(false);
    }
  }

  async function toggleFileSharing(on: boolean): Promise<void> {
    try {
      const applied = await ops.setFileSharing(on);
      if (applied) {
        fileSharing.set(ops.getFileSharing());
        notice.set(on ? "File sharing turned on." : "File sharing turned off.");
      }
    } catch (err) {
      setError(err);
    }
  }

  async function addSharedFolder(path: string): Promise<void> {
    try {
      const result = await ops.shareFolder(path);
      sharedFolders.set(ops.getSharedFolders());
      if (result === "added") notice.set(`Shared ${path}`);
      else if (result === "duplicate") notice.set("Already shared.");
      else if (result === "reserved") notice.set(`Can't share ${path}.`);
    } catch (err) {
      setError(err);
    }
  }

  async function removeSharedFolder(path: string): Promise<void> {
    try {
      await ops.unshareFolder(path);
      sharedFolders.set(ops.getSharedFolders());
      notice.set(`Stopped sharing ${path}`);
    } catch (err) {
      setError(err);
    }
  }

  async function turnOnLan(): Promise<void> {
    try {
      await ops.enableLan();
      lanEnabled.set(ops.isLanEnabled());
      await ensureHold();
      await scan();
    } catch (err) {
      setError(err);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stationHold?.release();
    stationHold = null;
    for (const off of unsubs.splice(0)) off();
  }

  return {
    mode,
    serviceFilter,
    scanning,
    busy,
    notice,
    error,
    status,
    lanEnabled,
    mounts,
    fileSharing,
    sharedFolders,
    servers,
    selectedServerId,
    selectedServer,
    probeInfo,
    volumes,
    selectedVolume,
    currentPath,
    entries,
    selectedEntryPath,
    selectedEntry,
    activeMountForSelectedVolume,
    credentialsLabel,
    activate,
    dispose,
    setMode: (next) => {
      mode.set(next);
    },
    setServiceFilter: (next) => {
      serviceFilter.set(next);
      void scan();
    },
    scan,
    selectServer,
    connectAddress,
    setCredentials,
    selectVolume,
    navigateTo,
    navigateUp,
    refreshDirectory,
    selectEntry: (p) => {
      selectedEntryPath.set(p);
    },
    mountSelectedVolume,
    mountVolumeByName,
    ejectMount,
    openMountedPath,
    createFolder,
    uploadFile,
    downloadEntry,
    deleteEntry,
    toggleFileSharing,
    addSharedFolder,
    removeSharedFolder,
    turnOnLan,
  };
}
