// Phase 2 boot plan, dual-mount layout, per-architecture `/nix/store` paths,
// `rootfstype=9p` + `switch_root` cmdline builder/parser, and reset-by-deleting-
// `appDataFolder("linux")` support (#2562).
//
// Pure, headless, leaf-safe (no DOM or IndexedDB at module load).

import { readLocalStorage } from "../../../platform/storage.ts";
import {
  LINUX_ROOT_PATH,
  LINUX_ROOT_SUBPATH,
} from "../../../system/files/internal/folder-policy.ts";
import {
  mountOptionsForCacheMode,
  type LinuxRootCacheMode,
  type LinuxRootCachePolicy,
} from "./linux-root-fs.ts";
import type { LinuxEngineChoice } from "./mode.ts";

/** Opt-in storage flag gating the 9P root boot path until external initramfs
 *  images (nix-wasm & unkernel) are rebuilt with `rootfstype=9p` + `switch_root`. */
export const LINUX_NINEP_ROOT_FLAG = "yore.linux.ninepRoot";

/** Standard mount tags advertised to the guest initramfs. */
export const NINEP_ROOT_MOUNT_TAG = "linuxroot";
export const NINEP_NIXSTORE_MOUNT_TAG = "nixstore";

export type LinuxGuestArch = "wasm32-linux" | "aarch64-linux" | "x86_64-linux";
export type NinePTransportKind = "virtio" | "vsock";

export interface NinePRootFeatureStorage {
  getItem(key: string): string | null;
}

export function isNinePRootEnabled(storage?: NinePRootFeatureStorage): boolean {
  try {
    const val = storage
      ? storage.getItem(LINUX_NINEP_ROOT_FLAG)
      : readLocalStorage(LINUX_NINEP_ROOT_FLAG);
    return val === "1" || val === "true";
  } catch {
    return false;
  }
}

export function archForLinuxEngine(engine: LinuxEngineChoice): LinuxGuestArch {
  return engine === "debian" ? "aarch64-linux" : "wasm32-linux";
}

/** Guest-root-relative path under `appDataFolder("linux")` where the Nix store
 *  lives. Passing `arch` selects a per-architecture directory so `wasm32-linux`
 *  and `aarch64-linux` store derivations coexist without collisions while each
 *  guest mounts its own store at `/nix/store`. */
export function nixStoreGuestSubPath(arch?: LinuxGuestArch): string {
  return arch ? `/nix/store/${arch}` : "/nix/store";
}

/** Full YoreFS path for the Nix store backing directory. */
export function nixStoreHostPath(arch?: LinuxGuestArch): string {
  return `${LINUX_ROOT_PATH}${nixStoreGuestSubPath(arch)}`;
}

export interface NinePMountSpec {
  readonly tag: string;
  readonly target: string;
  readonly aname: string;
  readonly cacheMode: LinuxRootCacheMode;
  readonly readOnly: boolean;
  readonly transport: NinePTransportKind;
  readonly msize: number;
  readonly mountOptions: string;
}

export interface VirtualMountSpec {
  readonly target: string;
  readonly fstype: "tmpfs" | "devtmpfs" | "proc" | "sysfs";
  readonly options?: string;
}

export interface NinePMountPlan {
  readonly rootSubPath: string;
  readonly hostRootPath: string;
  readonly arch: LinuxGuestArch;
  readonly root: NinePMountSpec;
  readonly nixStore: NinePMountSpec;
  readonly homeCacheMode: LinuxRootCacheMode;
  readonly cachePolicy: LinuxRootCachePolicy;
  readonly virtualMounts: readonly VirtualMountSpec[];
}

export interface BuildNinePMountPlanOptions {
  readonly engine?: LinuxEngineChoice;
  readonly arch?: LinuxGuestArch;
  readonly transport?: NinePTransportKind;
  /** Default 500 KiB for virtio-9p (kernel ceiling), 512 KiB for vsock. */
  readonly msize?: number;
  /** Store derivations under `/nix/store/<arch>` (default `true`). Pass `false` for flat `/nix/store`. */
  readonly perArchStore?: boolean;
  readonly rootSubPath?: string;
}

export function buildNinePMountPlan(options: BuildNinePMountPlanOptions = {}): NinePMountPlan {
  const engine = options.engine ?? "mmu";
  const arch = options.arch ?? archForLinuxEngine(engine);
  const transport: NinePTransportKind =
    options.transport ?? (engine === "debian" ? "vsock" : "virtio");
  const msize = options.msize ?? (transport === "virtio" ? 500 * 1024 : 512 * 1024);
  const perArchStore = options.perArchStore ?? true;
  const nixAname = nixStoreGuestSubPath(perArchStore ? arch : undefined);
  const rootSubPath = options.rootSubPath ?? LINUX_ROOT_SUBPATH;

  const rootOpts = mountOptionsForCacheMode("none", { trans: transport, msize });
  const nixOpts = `${mountOptionsForCacheMode("loose", { trans: transport, msize })},ro`;

  const homePrefix = LINUX_ROOT_PATH.slice(0, LINUX_ROOT_PATH.length - LINUX_ROOT_SUBPATH.length);
  return {
    rootSubPath,
    hostRootPath: `${homePrefix}${rootSubPath}`,
    arch,
    root: {
      tag: NINEP_ROOT_MOUNT_TAG,
      target: "/",
      aname: "/",
      cacheMode: "none",
      readOnly: false,
      transport,
      msize,
      mountOptions: rootOpts,
    },
    nixStore: {
      tag: NINEP_NIXSTORE_MOUNT_TAG,
      target: "/nix/store",
      aname: nixAname,
      cacheMode: "loose",
      readOnly: true,
      transport,
      msize,
      mountOptions: nixOpts,
    },
    homeCacheMode: "none",
    cachePolicy: {
      defaultMode: "none",
      rules: [
        { prefix: "/nix/store", mode: "loose" },
        { prefix: "/home", mode: "none" },
      ],
    },
    virtualMounts: [
      { target: "/proc", fstype: "proc" },
      { target: "/sys", fstype: "sysfs" },
      { target: "/dev", fstype: "devtmpfs" },
      { target: "/tmp", fstype: "tmpfs", options: "mode=1777" },
      { target: "/run", fstype: "tmpfs", options: "mode=0755" },
    ],
  };
}

export interface BuildNinePRootCmdlineOptions {
  readonly plan?: NinePMountPlan;
  readonly engine?: LinuxEngineChoice;
  readonly arch?: LinuxGuestArch;
  readonly transport?: NinePTransportKind;
  readonly perArchStore?: boolean;
  readonly init?: string;
  readonly rdinit?: string;
  readonly user?: string;
  readonly host?: string;
  readonly reset?: "system";
  readonly system?: string;
  readonly wayland?: boolean;
}

/** Build a kernel command line for booting via `rootfstype=9p` + initramfs `switch_root`. */
export function buildNinePRootCmdline(options: BuildNinePRootCmdlineOptions = {}): string {
  const engine = options.engine ?? "mmu";
  const plan =
    options.plan ??
    buildNinePMountPlan({
      engine,
      arch: options.arch,
      transport: options.transport,
      perArchStore: options.perArchStore,
    });
  const tokens: string[] = [];

  if (engine === "debian") {
    tokens.push("console=hvc0");
    tokens.push(`rdinit=${options.rdinit ?? "/init"}`);
    if (options.wayland !== false) tokens.push("kw.wayland=1");
  } else {
    tokens.push("maxcpus=1");
    tokens.push("rcupdate.rcu_expedited=1");
    tokens.push("mitigations=off");
    tokens.push("console=hvc");
    tokens.push("console=ttyS0");
    tokens.push(`init=${options.init ?? "/sbin/init"}`);
  }

  tokens.push(`root=${plan.root.tag}`);
  tokens.push("rootfstype=9p");
  tokens.push(`rootflags=${plan.root.mountOptions}`);
  tokens.push("rw");
  tokens.push("yore.root=9p");
  tokens.push("yore.switch_root=1");
  tokens.push(`yore.arch=${plan.arch}`);
  tokens.push(`yore.nixstore=${plan.nixStore.tag}`);
  tokens.push(`yore.nixstore_aname=${plan.nixStore.aname}`);
  tokens.push(`yore.nixstore_flags=${plan.nixStore.mountOptions}`);

  if (options.user) tokens.push(`yore.user=${options.user}`);
  if (options.host) tokens.push(`yore.host=${options.host}`);
  if (options.reset === "system") tokens.push("yore.reset=system");
  if (options.system) tokens.push(`yore.system=${options.system}`);

  return tokens.join(" ");
}

export interface ParsedNinePRootCmdline {
  readonly root?: string;
  readonly rootfstype?: string;
  readonly rootflags?: string;
  readonly switchRoot: boolean;
  readonly arch?: string;
  readonly nixStoreTag?: string;
  readonly nixStoreAname?: string;
  readonly nixStoreFlags?: string;
  readonly user?: string;
  readonly host?: string;
  readonly reset?: "system";
  readonly system?: string;
}

export function parseNinePRootCmdline(cmdline: string): ParsedNinePRootCmdline {
  let root: string | undefined;
  let rootfstype: string | undefined;
  let rootflags: string | undefined;
  let switchRoot = false;
  let arch: string | undefined;
  let nixStoreTag: string | undefined;
  let nixStoreAname: string | undefined;
  let nixStoreFlags: string | undefined;
  let user: string | undefined;
  let host: string | undefined;
  let reset: "system" | undefined;
  let system: string | undefined;

  for (const token of cmdline.split(/\s+/)) {
    if (!token) continue;
    const eq = token.indexOf("=");
    if (eq <= 0) continue;
    const key = token.slice(0, eq);
    const value = token.slice(eq + 1);
    if (!value) continue;
    switch (key) {
      case "root":
        root = value;
        break;
      case "rootfstype":
        rootfstype = value;
        break;
      case "rootflags":
        rootflags = value;
        break;
      case "yore.switch_root":
        switchRoot = value === "1" || value === "true";
        break;
      case "yore.arch":
        arch = value;
        break;
      case "yore.nixstore":
        nixStoreTag = value;
        break;
      case "yore.nixstore_aname":
        nixStoreAname = value;
        break;
      case "yore.nixstore_flags":
        nixStoreFlags = value;
        break;
      case "yore.user":
        user = value;
        break;
      case "yore.host":
        host = value;
        break;
      case "yore.reset":
        if (value === "system") reset = "system";
        break;
      case "yore.system":
        system = value;
        break;
    }
  }

  return {
    root,
    rootfstype,
    rootflags,
    switchRoot,
    arch,
    nixStoreTag,
    nixStoreAname,
    nixStoreFlags,
    user,
    host,
    reset,
    system,
  };
}

/** Minimal VFS surface needed to reset `appDataFolder("linux")` by deleting it. */
export interface LinuxNinePResetVfs {
  stat(path: string): Promise<{ type?: string | null } | null | undefined>;
  list(
    path: string,
  ): Promise<Array<{ path?: string | null; name?: string | null; type?: string | null }>>;
  remove(path: string): Promise<unknown>;
}

async function removeSubtree(vfs: LinuxNinePResetVfs, path: string): Promise<number> {
  const st = await vfs.stat(path);
  if (!st) return 0;
  let removed = 0;
  if (st.type === "folder") {
    const entries = await vfs.list(path).catch(() => []);
    for (const entry of entries) {
      const childPath = entry.path ?? (entry.name ? `${path}/${entry.name}` : undefined);
      if (!childPath) continue;
      removed += await removeSubtree(vfs, childPath);
    }
  }
  await vfs.remove(path);
  return removed + 1;
}

export interface ResetLinuxNinePRootOptions {
  /** Root VFS path (defaults to `LINUX_ROOT_PATH`). */
  readonly rootPath?: string;
  /** When `true` (default), delete the entire `appDataFolder("linux")` folder.
   *  When `false`, delete system files inside `appDataFolder("linux")` while
   *  preserving its `home/` subtree. */
  readonly deleteHome?: boolean;
}

/** Reset the 9P-backed Linux guest root by deleting `appDataFolder("linux")`
 *  (or everything except `home/` when `deleteHome` is `false`). */
export async function resetLinuxNinePRoot(
  vfs: LinuxNinePResetVfs,
  options: ResetLinuxNinePRootOptions = {},
): Promise<{ removedEntries: number; preservedHome: boolean }> {
  const rootPath = options.rootPath ?? LINUX_ROOT_PATH;
  const deleteHome = options.deleteHome ?? true;
  const rootStat = await vfs.stat(rootPath);
  if (!rootStat) {
    return { removedEntries: 0, preservedHome: false };
  }

  if (deleteHome) {
    const removedEntries = await removeSubtree(vfs, rootPath);
    return { removedEntries, preservedHome: false };
  }

  let removedEntries = 0;
  let preservedHome = false;
  const entries = await vfs.list(rootPath).catch(() => []);
  for (const entry of entries) {
    const name = entry.name ?? entry.path?.split("/").pop();
    const childPath = entry.path ?? (name ? `${rootPath}/${name}` : undefined);
    if (!childPath || !name) continue;
    if (name === "home") {
      preservedHome = true;
      continue;
    }
    removedEntries += await removeSubtree(vfs, childPath);
  }
  return { removedEntries, preservedHome };
}
