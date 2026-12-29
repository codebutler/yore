// AppleTalk file serving, discovery, AFP client operations, and YoreFS volume mounting.
//
// A Mac on the Yore LAN (Machines' System 7.5 on Basilisk II speaks EtherTalk
// Phase 2) that opens Chooser ▸ AppleShare sees this computer, by its
// computer name, as an AppleShare file server, and mounts each shared folder
// as a volume (Guest). What is offered is exactly what sdk/system/sharing.ts
// says for YoreNet neighbors: the computer name, File Sharing on or off, and
// the shared folders, with the same drop-box rule — a Mac reads everything and
// may add new files directly inside a shared folder, nothing more.
//
// The protocol engine is AfterTalk (AppleTalk + AFP in Swift), compiled to
// WebAssembly (vendor/aftertalk) and run in a worker that is one more station
// on the virtual LAN (vnet's host station port). Interactive tools (the
// AfterTalk app, the `aft` Terminal CLI, and mounted AFP volumes under
// `/Volumes/<Name>`) can also hold the station on demand and speak EtherTalk
// Phase 2 or AFP-over-TCP/DSI over `vnet`.
//
// Debug: localStorage["yore.appletalk.debug"]="1" → `[appletalk]` lines for
// the whole pipeline and `yoreAppleTalk.dump()`.

import { property, type BusProperty } from "./bus.ts";
import { OFF, type AppleTalkService, type AppleTalkStatus } from "./appletalk/internal/service.ts";
import { appleTalkWorkerTransport } from "./appletalk/internal/transport.ts";
import { afpMounts, listAfpMounts, type MountedAfpVolume } from "./files/internal/afp-mount.ts";
import type { AfpCredentials } from "./appletalk/internal/afp-client.ts";
import type {
  AfpItemInfo,
  AfpVolumeInfo,
  AppleTalkProbeResult,
  AppleTalkServiceEntry,
  MountAfpOptions,
} from "./appletalk/internal/operations.ts";

export type {
  AppleTalkState,
  AppleTalkStatus,
  AppleTalkMac,
} from "./appletalk/internal/service.ts";
export type { MountedAfpVolume } from "./files/internal/afp-mount.ts";
export type { AfpCredentials } from "./appletalk/internal/afp-client.ts";
export type {
  AfpItemInfo,
  AfpVolumeInfo,
  AppleTalkProbeResult,
  AppleTalkServiceEntry,
  MountAfpOptions,
} from "./appletalk/internal/operations.ts";

/** The file server's state: off, starting, serving, error or unavailable, with its name, address and volumes. */
export const appleTalkStatus: BusProperty<AppleTalkStatus> = property<AppleTalkStatus>(
  "yore.appletalk.status",
  OFF,
);

/** Currently mounted AFP volumes in YoreFS (`/Volumes/<Name>`). */
export { afpMounts, listAfpMounts };

let started: Promise<AppleTalkService> | null = null;

function ensureService(): Promise<AppleTalkService> {
  return (started ??= import("./appletalk/internal/wiring.ts").then(({ wireAppleTalk }) =>
    wireAppleTalk((status) => {
      appleTalkStatus.set(status);
    }),
  ));
}

/**
 * Starts following the LAN and sharing, serving whenever they allow it.
 *
 * Idempotent. The shell calls it once a guest first joins the LAN; the
 * engine, its worker and the virtual network module load only then.
 */
export async function startAppleTalk(): Promise<void> {
  await ensureService();
}

/**
 * Holds the AppleTalk station active on the virtual LAN even with no VM guest
 * attached (used by the AfterTalk app). Call `release()` when done.
 */
export async function acquireAppleTalkStation(
  opts: { enableLan?: boolean } = {},
): Promise<{ release(): void }> {
  const { acquireLiveStation } = await import("./appletalk/internal/operations.ts");
  const { release } = await acquireLiveStation(ensureService, opts);
  return { release };
}

/** Discovers AppleTalk services (NBP) on the virtual LAN. */
export async function discoverAppleTalk(
  opts: { type?: string; timeoutMs?: number; includeSelf?: boolean; enableLan?: boolean } = {},
): Promise<AppleTalkServiceEntry[]> {
  const { discoverServices } = await import("./appletalk/internal/operations.ts");
  return discoverServices(ensureService, opts);
}

/** Probes an AppleTalk or AFP-over-TCP/DSI server for its info block. */
export async function probeAppleTalkServer(
  target: string,
  opts: { timeoutMs?: number } = {},
): Promise<AppleTalkProbeResult> {
  const { probeServer } = await import("./appletalk/internal/operations.ts");
  return probeServer(ensureService, target, opts);
}

/** Lists AFP volumes offered by a server. */
export async function listAfpVolumes(
  target: string,
  creds?: AfpCredentials,
): Promise<AfpVolumeInfo[]> {
  const { listServerVolumes } = await import("./appletalk/internal/operations.ts");
  return listServerVolumes(ensureService, target, creds);
}

/** Lists entries in a directory on an AFP volume. */
export async function browseAfpDirectory(
  target: string,
  volume: string,
  path = "/",
  creds?: AfpCredentials,
): Promise<AfpItemInfo[]> {
  const { browseDirectory } = await import("./appletalk/internal/operations.ts");
  return browseDirectory(ensureService, target, volume, path, creds);
}

/** Stats a single path on an AFP volume. */
export async function statAfpPath(
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<AfpItemInfo> {
  const { statRemotePath } = await import("./appletalk/internal/operations.ts");
  return statRemotePath(ensureService, target, volume, path, creds);
}

/** Reads a file's data fork from an AFP volume. */
export async function readAfpFile(
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<Uint8Array> {
  const { readRemoteFile } = await import("./appletalk/internal/operations.ts");
  return readRemoteFile(ensureService, target, volume, path, creds);
}

/** Writes bytes to a file's data fork on an AFP volume. */
export async function writeAfpFile(
  target: string,
  volume: string,
  path: string,
  bytes: Uint8Array,
  creds?: AfpCredentials,
): Promise<void> {
  const { writeRemoteFile } = await import("./appletalk/internal/operations.ts");
  return writeRemoteFile(ensureService, target, volume, path, bytes, creds);
}

/** Creates a directory on an AFP volume. */
export async function mkdirAfp(
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<void> {
  const { createRemoteDir } = await import("./appletalk/internal/operations.ts");
  return createRemoteDir(ensureService, target, volume, path, creds);
}

/** Deletes a file or directory on an AFP volume. */
export async function removeAfp(
  target: string,
  volume: string,
  path: string,
  creds?: AfpCredentials,
): Promise<void> {
  const { removeRemotePath } = await import("./appletalk/internal/operations.ts");
  return removeRemotePath(ensureService, target, volume, path, creds);
}

/** Mounts an AFP volume into YoreFS (default `/Volumes/<VolumeName>`). */
export async function mountAfpShare(opts: MountAfpOptions): Promise<MountedAfpVolume> {
  const { mountAfpVolume } = await import("./appletalk/internal/operations.ts");
  return mountAfpVolume(ensureService, opts);
}

/** Unmounts a mounted AFP volume from YoreFS. */
export async function unmountAfpShare(mountPath: string): Promise<boolean> {
  const { unmountAfpVolume } = await import("./appletalk/internal/operations.ts");
  return unmountAfpVolume(mountPath);
}

/**
 * Asks before a change that would cut off a Mac's copy in progress.
 *
 * Turning File Sharing off, changing the shared folders, renaming the
 * computer and turning the virtual network off all end every Mac's session
 * (the server restarts or stops; connected Macs are warned and the user gets
 * a notice either way). Only a file that is just being written suffers by
 * that, so only then is the user asked: true when nothing is being written to this
 * computer or the user chose to go ahead. Call it BEFORE making the change.
 *
 * @example
 * ```ts
 * import { confirmMacWritesStop } from "../../sdk/system/appletalk.ts";
 * if (await confirmMacWritesStop("Turn File Sharing Off")) {
 *   // …turn it off
 * }
 * ```
 */
export async function confirmMacWritesStop(action: string): Promise<boolean> {
  const remote = appleTalkWorkerTransport();
  if (remote) return remote.confirmMacWritesStop(action);
  const status = appleTalkStatus.get();
  if (!started || status.state !== "serving" || !status.macs.length) return true;
  const writing = (await started).filesBeingWritten;
  if (writing === 0) return true;
  const { confirmDialog } = await import("./dialog.ts");
  const what = writing === 1 ? "a file" : `${String(writing)} files`;
  return confirmDialog(
    `A Mac is still copying ${what} to “${String(status.serverName)}”. ${action} anyway? The copy will be incomplete.`,
    { title: action, okLabel: action, cancelLabel: "Cancel" },
  );
}

/**
 * Puts what Macs have written to files they still have open into those files.
 *
 * That happens by itself soon after each write. Call it where the program
 * that runs a Mac is about to go, once the Mac is off.
 */
export async function storeMacWrites(): Promise<void> {
  const remote = appleTalkWorkerTransport();
  if (remote) await remote.storeMacWrites();
  else await (await started)?.stored();
}
