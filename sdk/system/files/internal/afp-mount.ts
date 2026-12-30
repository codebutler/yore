// AFP volume mounting service — glues a live AfterTalk AFP session + opened
// volume to a removable YoreFS mount at `/Volumes/<VolumeName>` (or a
// caller-specified mountpoint), following the `iso-mount.ts` and `host-mount.ts`
// conventions.
//
// Double-clicking a mounted volume in Filer opens it directly; Eject in the
// icon/sidebar context menu and `umount` / `aft afp umount` route back through
// `ejectAfpMount()`. Mounts are session-scoped.

import { property, type BusProperty } from "../../bus.ts";
import { stat, unmount, isEjectable } from "../../files.ts";
import { invalidate } from "./changes.ts";
import { mount } from "./mount-table.ts";
import { createAfpFs } from "./backends/afp-fs.ts";
import type { AfpClientSession } from "../../appletalk/internal/afp-client.ts";
import type { OpenedVolume } from "../../appletalk/internal/afp.ts";

const VOLUME_ICON = "px-hdd";
const DEFAULT_MOUNT_BASE = "/Volumes";

/** Metadata for one currently mounted AFP volume in YoreFS. */
export interface MountedAfpVolume {
  /** Absolute YoreFS mount path (e.g. "/Volumes/Shared"). */
  readonly path: string;
  /** Server name (as discovered or entered). */
  readonly server: string;
  /** Server address ("net.node" for EtherTalk, or "host:port" for DSI/TCP). */
  readonly address: string;
  /** Underlying transport ("appletalk" or "dsi"). */
  readonly transport: "appletalk" | "dsi";
  /** AFP volume name on the remote server. */
  readonly volume: string;
  /** True when mounted read-only (volume flag or user `--read-only`). */
  readonly readOnly: boolean;
  /** Authenticated user name, or null for Guest. */
  readonly user: string | null;
  /** Unix ms when mounted. */
  readonly mountedAt: number;
}

interface ActiveMount {
  readonly info: MountedAfpVolume;
  readonly dispose: () => Promise<void>;
}

let counter = 0;
const active = new Map<string, ActiveMount>();

/** Live bus property of all currently mounted AFP volumes. */
export const afpMounts: BusProperty<readonly MountedAfpVolume[]> = property<
  readonly MountedAfpVolume[]
>("yore.appletalk.mounts", []);

function publish(): void {
  afpMounts.set([...active.values()].map((entry) => entry.info));
}

function sanitizeVolumeName(name: string): string {
  const clean = name.trim().replace(/[/\\]/g, ":").slice(0, 64);
  return clean || "AFP Volume";
}

function normalizeMountPath(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") throw new Error("Mount path cannot be root (/)");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

async function freeMountPath(name: string, base = DEFAULT_MOUNT_BASE): Promise<string> {
  const safe = sanitizeVolumeName(name);
  let candidate = `${base}/${safe}`;
  for (let n = 2; await stat(candidate); n++) {
    candidate = `${base}/${safe} ${String(n)}`;
  }
  return candidate;
}

export interface MountAfpSessionOptions {
  readonly session: AfpClientSession;
  readonly volume: OpenedVolume;
  readonly server: string;
  readonly address: string;
  readonly transport: "appletalk" | "dsi";
  readonly volumeName: string;
  readonly mountPath?: string | null;
  readonly readOnly?: boolean;
  readonly user?: string | null;
  /** Called on unmount to close the session / release any station hold. */
  readonly onDispose?: () => void | Promise<void>;
}

/**
 * Mounts an already-opened AFP volume into YoreFS.
 * Returns the mounted volume record (with its resolved mount path).
 */
export async function mountAfpSession(opts: MountAfpSessionOptions): Promise<MountedAfpVolume> {
  const path = opts.mountPath
    ? normalizeMountPath(opts.mountPath)
    : await freeMountPath(opts.volumeName);

  if (active.has(path) || (await stat(path))) {
    throw new Error(`Mount point is already in use: ${path}`);
  }

  const readOnly = Boolean(opts.readOnly) || opts.volume.readOnly;
  const rootName = path.slice(path.lastIndexOf("/") + 1) || opts.volumeName;
  const fs = createAfpFs({
    session: opts.session,
    volume: opts.volume,
    key: String(++counter),
    rootName,
    readOnly,
    icon: VOLUME_ICON,
    onDispose: opts.onDispose,
  });

  const info: MountedAfpVolume = {
    path,
    server: opts.server,
    address: opts.address,
    transport: opts.transport,
    volume: opts.volumeName,
    readOnly,
    user: opts.user ?? null,
    mountedAt: Date.now(),
  };

  mount(path, fs, {
    xattrs: {
      "/": {
        icon: VOLUME_ICON,
      },
    },
    removable: true,
  });

  active.set(path, { info, dispose: () => fs.dispose() });
  publish();
  invalidate("/", { kind: "mount" });
  invalidate(DEFAULT_MOUNT_BASE, { kind: "mount" });
  return info;
}

/** Ejects a mounted AFP volume at `path`, closing its AFP session and releasing holds. */
export async function ejectAfpMount(path: string): Promise<boolean> {
  const norm = path.trim().replace(/\/+$/, "");
  const entry = active.get(norm);
  if (!entry) return false;
  active.delete(norm);
  try {
    unmount(norm);
  } catch {
    /* already unmounted from VFS */
  }
  await entry.dispose().catch(() => {});
  publish();
  invalidate("/", { kind: "unmount" });
  invalidate(DEFAULT_MOUNT_BASE, { kind: "unmount" });
  return true;
}

/** Ejects every currently mounted AFP volume (useful on shutdown or tests). */
export async function ejectAllAfpMounts(): Promise<void> {
  const paths = [...active.keys()];
  for (const path of paths) await ejectAfpMount(path);
}

/** Returns all currently mounted AFP volumes. */
export function listAfpMounts(): readonly MountedAfpVolume[] {
  return [...active.values()].map((e) => e.info);
}

/** True when `path` is the root of a mounted AFP volume. */
export function isAfpMount(path: string): boolean {
  return active.has(path) && isEjectable(path);
}
