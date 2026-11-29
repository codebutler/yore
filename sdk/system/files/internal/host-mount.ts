// Host-folder mounting service. The platform owns picker, persistence,
// permissions, and native handles; this module only turns an opaque grant
// into a VFS mount and tracks its semantic mount path.

import { stat, unmount } from "../../files.ts";
import { mount } from "./mount-table.ts";
import { invalidate } from "./changes.ts";
import {
  canPickHostDirectory,
  forgetHostDirectory,
  hostDirectoryKey,
  hostDirectoryName,
  pickHostDirectory,
  rememberedHostDirectories,
  sameHostDirectory,
  rememberHostDirectory,
  type HostDirectoryGrant,
} from "../../../platform/host-directory.ts";
import { createHostFs } from "./backends/host-fs.ts";

const VOLUME_ICON = "px-monitor";

const active = new Map<string, { key: string; grant: HostDirectoryGrant }>();

export function supportsHostMounts(): boolean {
  return canPickHostDirectory();
}

function volumeName(grant: HostDirectoryGrant): string {
  const name = hostDirectoryName(grant).trim().replace(/[/\\]/g, "_").slice(0, 64);
  return name || "Host Folder";
}

async function freeMountPath(name: string): Promise<string> {
  let candidate = "/" + name;
  for (let n = 2; await stat(candidate); n++) candidate = `/${name} ${String(n)}`;
  return candidate;
}

async function mountGrant(grant: HostDirectoryGrant): Promise<string> {
  const path = await freeMountPath(volumeName(grant));
  const key = hostDirectoryKey(grant);
  const fs = createHostFs({ grant, key, rootName: path.slice(1), icon: VOLUME_ICON });
  mount(path, fs, { xattrs: { "/": { icon: VOLUME_ICON } } });
  active.set(path, { key, grant });
  return path;
}

// Pick a host folder and mount it. Resolves to the mounted volume path, or
// null when the user cancels the picker. Re-picking an already-mounted folder
// returns the existing volume path. `grant` is an opaque platform capability;
// it is useful to tests and to callers that already completed a picker flow.
export async function mountHostFolder({ grant }: { grant?: HostDirectoryGrant } = {}): Promise<
  string | null
> {
  const selected = grant ?? (await pickHostDirectory());
  if (!selected) return null;
  for (const [path, info] of active) {
    if (await sameHostDirectory(info.grant, selected)) return path;
  }
  const path = await mountGrant(selected);
  try {
    await rememberHostDirectory(selected);
  } catch (error) {
    console.warn("[host-mount] could not persist handle (mount is session-only):", error);
  }
  return path;
}

// Re-mount every remembered handle at boot. Silent: no permission requests
// happen here (there is no user gesture yet); the first volume operation can
// re-authorize through the platform capability.
export async function remountRemembered(): Promise<void> {
  if (!supportsHostMounts()) return;
  const grants = await rememberedHostDirectories();
  for (const grant of grants) {
    try {
      await mountGrant(grant);
    } catch (error) {
      console.warn("[host-mount] remount failed for", hostDirectoryName(grant), error);
    }
  }
  if (grants.length) invalidate("/", { kind: "mount" });
}

// Eject the host volume at `path` and forget its remembered grant.
export function ejectHostMount(path: string): boolean {
  const info = active.get(path);
  if (!info) return false;
  unmount(path);
  active.delete(path);
  forgetHostDirectory(info.grant).catch(() => {});
  return true;
}

export function isHostMount(path: string): boolean {
  return active.has(path);
}

// True when `entry`/id lives on any host mount (used by the shell to swap Move
// to Trash for a real Delete — the trash can't cross mounts).
export function isHostEntryId(id: string): boolean {
  return typeof id === "string" && id.startsWith("host:");
}
