export { UnsupportedJspiError } from "../platform/vendors/unkernel/protocol.ts";
export { DebianImageUnavailableError } from "../system/packages/internal/linux-debian-channel.ts";
export type { LinuxEngineChoice } from "./linux/internal/mode.ts";
import { createUnkernelService } from "./linux/internal/unkernel-service.ts";
// kernel-service.js — the singleton linux-wasm kernel behind the Linux app
// (ticket #74, docs/linux.md §13.1). ONE kernel boots and stays resident as a
// background service (tray icon; survives all windows closing — booting is
// expensive); each terminal window binds its own hvc console. Relaunch / "New
// Terminal" opens another window on the same kernel; "Shut Down" tears it down.
//
// Instantiated by the Linux app's create() closure (NOT module-level state), so
// its lifetime tracks the app's registry record — which the tray icon keeps
// alive across window closes. A fresh create() builds a fresh service.

import {
  bootNixSystem,
  makeConsoleSession,
  ENGINE_ABI,
  type NinePRootBootOptions,
} from "../../vendor/linux-wasm/runtime/index.ts";
import { serveCtlVsock } from "./emulator/internal/guest-ctl/vsock.ts";
import type { CtlSeams } from "../system/vnet/internal/guest-ctl/protocol.ts";
import { createGuestAudioSink } from "./linux/internal/guest-audio.ts";
import { serveGuestFs } from "./linux/internal/guest-fs.ts";
import { serveGuestTray } from "./linux/internal/guest-tray.ts";
import { syncGuestFilesystems } from "./linux/internal/guest-sync.ts";
import {
  getWaylandCompositor,
  type WaylandCompositor,
  type WaylandGuestFd,
} from "../platform/vendors/wayland/compositor.ts";
import { waylandWindowHost } from "./linux/internal/wayland-window-host.ts";
import * as vfs from "../system/files.ts";
import { notify } from "../system/notify.ts";
import { mount as mountBackend } from "../system/files/internal/mount-table.ts";
import * as vnet from "../system/vnet.ts";
import { wrapNetForDebug } from "./linux/internal/net-debug.ts";
import {
  NINEP_ROOT_MIN_ENGINE_ABI,
  checkImageAbi,
  ensureLinuxImage,
} from "../system/packages/internal/linux-channel.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import {
  selectLinuxService,
  type LinuxKernelService,
  type LinuxActivity,
} from "./linux/internal/service.ts";
export type { LinuxKernelService } from "./linux/internal/service.ts";
import type { LinuxEngineChoice, NixWasmMode } from "./linux/internal/mode.ts";
import { lastGuestStatusLine } from "./linux/internal/boot-progress.ts";
import { liveWriteSizes } from "../system/files/internal/open-write.ts";
import { ninePVfs } from "../system/files/internal/ninep-vfs.ts";
import { openReadSource } from "../system/files/internal/open-read-source.ts";
import { getDevHook } from "../platform/dev-hooks.ts";
import { acquireResourceLock, type ResourceLock } from "../system/locks.ts";
import {
  DEFAULT_STATE_DISK_BYTES,
  LINUX_LOCK_NAME,
  linuxRoot,
  acknowledgeGuestBootExport,
  advertiseGuestBootDurability,
  archiveGuestBootMirror,
  appendStateDiskOverlay,
  deleteStateDiskOverlay,
  guestBootExportManifest,
  guestBootExportProgress,
  guestBootCommitMatches,
  linuxBootDir,
  loadBootMirror,
  loadLinuxState,
  materializeStateDiskImage,
  recoverInterruptedLinuxInstall,
  rollbackBootGeneration,
  resetLinuxState,
  commitInstalledLinuxState,
  saveLinuxState,
  writeBootSelection,
  writeBootMirror,
  type BootMirrorManifest,
} from "./linux/internal/linux-store.ts";
import {
  engineRootHostPath,
  isNinePRootEnabled,
  nixStoreGuestSubPath,
  nixStoreHostPath,
  resetLinuxNinePRoot,
  type LinuxNinePResetVfs,
} from "./linux/internal/ninep-boot-plan.ts";
import {
  purgeNinePRootSubtree,
  rollbackNinePRootGeneration,
} from "./linux/internal/ninep-root-profile.ts";
import {
  startNinePRootSession,
  type NinePRootSession,
} from "./linux/internal/ninep-root-session.ts";
import {
  checkSystemOffered,
  followFirstStart,
  packagesGone,
  prepareSystem,
} from "./linux/internal/system-source.ts";
import { LinuxStoppedError, unlessStopped } from "./linux/internal/stopped.ts";

function linuxDebug(flag: string, prefix: string, payload: Record<string, unknown>) {
  if (readLocalStorage(flag) === "1") console.log(prefix, payload);
}

function bootExportDbg(payload: Record<string, unknown>) {
  linuxDebug("yore.linux.bootExportDebug", "[linux-boot-export]", payload);
}

function initDbg(payload: Record<string, unknown>) {
  linuxDebug("yore.linux.initDebug", "[linux-init]", payload);
}

const DISK_AUTOSAVE_MS = 30_000;
const DISK_AUTOSAVE_DEBOUNCE_MS = 5_000;
// Later guest generations export over 9P, not the state block device, so no
// blk-dirty callback announces that an updated mirror is ready to commit.
const INSTALL_DURABILITY_POLL_MS = 500;

// The vendored engine lives under vendor/linux-wasm/; the guest image
// (vmlinux + initramfs + squashfs + nix-cache URL) comes from the versioned
// `linux` channel resolved by ensureLinuxImage() (pc#315). The engine is
// synced from nix-wasm — pc never builds or hand-edits it
// (see vendor/linux-wasm/SOURCE.md).

// The vendored engine's runtime shapes this module actually calls. The real
// import resolves straight to the untyped vendor .js on disk (allowJs +
// moduleResolution:"bundler"), so these are pc's own local, narrow declarations
// of the pieces it uses — mirroring boot.js's / session.js's own JSDoc
// @returns — not a real .d.ts for the whole engine surface.
interface NixConsole {
  write(data: Uint8Array | string): void;
  onData(cb: (bytes: Uint8Array) => void): () => void;
  resize(cols: number, rows: number): void;
  reset(): void;
}
interface NixNetDevice {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  setLinkUp(up: boolean): void;
}
interface NixSystemHandle {
  consoleCount: number;
  memory: WebAssembly.Memory;
  console(vtermno: number): NixConsole;
  pushIn(clientId: number, bytes: Uint8Array, fds?: WaylandGuestFd[]): void;
  pipeWrite?(pipe: number, bytes: Uint8Array): void;
  pipeClose?(pipe: number): void;
  net?: NixNetDevice;
  saveDisk?(): Uint8Array | null;
  hasStateDisk?(): boolean;
  kill(): void;
}
interface NixConsoleSession {
  write(data: Uint8Array | string): void;
  onData(cb: (bytes: Uint8Array) => void): () => void;
  resize(cols: number, rows: number): void;
  kill(): void;
  hangup(text?: string): void;
}

export type LinuxBootProgress =
  | { stage: "preparing"; mode: LinuxEngineChoice }
  | {
      stage: "restoring";
      mode: LinuxEngineChoice;
      installed: boolean;
      written?: number;
      total?: number;
    }
  | { stage: "starting"; mode: LinuxEngineChoice; installed: boolean }
  | {
      stage: "installing";
      mode: LinuxEngineChoice;
      written?: number;
      total?: number;
      detail?: string;
      file?: string;
      copying?: boolean;
    }
  | { stage: "saving"; mode: LinuxEngineChoice; written?: number; total?: number }
  | { stage: "ready"; mode: LinuxEngineChoice }
  | { stage: "stopped"; mode: LinuxEngineChoice }
  | { stage: "error"; mode: LinuxEngineChoice; message: string; fallbackOffered?: boolean };

/**
 * @param {{ vfs?: { mount: Function, unmount: Function }, ctl?: CtlSeams, mode?: () => NixWasmMode, onBootProgress?: (progress: LinuxBootProgress) => void }} [opts]
 */
export interface LinuxNinePRootOption {
  readonly enabled: boolean;
  readonly perArchStore?: boolean;
  readonly nixCacheBaseUrl?: string;
  readonly trustedPublicKeys?: readonly string[];
  readonly user?: string;
  readonly host?: string;
  readonly reset?: "system";
  readonly system?: string;
  readonly startSession?: typeof startNinePRootSession;
  readonly resetVfs?: LinuxNinePResetVfs;
}

export interface KernelServiceOptions {
  vfs?: typeof vfs & { mount: typeof mountBackend };
  ctl?: CtlSeams;
  mode?: () => NixWasmMode;
  onBootProgress?: (progress: LinuxBootProgress) => void;
  /** A new system does not come up. Answers whether to start it again; the
   *  signal says that the question is over. */
  onStartTrouble?: (message: string, closed: AbortSignal) => Promise<boolean>;
  /** 9P2000.L guest root over `appDataFolder("linux")` (#2562).
   *  Enabled by default; pass `false` or set `localStorage["yore.linux.ninepRoot"] = "0"`
   *  to fall back to the legacy state-disk path. */
  ninepRoot?: boolean | LinuxNinePRootOption;
  /** Optional dependency injection seams for headless unit tests. */
  _ensureLinuxImage?: typeof ensureLinuxImage;
  _bootNixSystem?: (opts: Parameters<typeof bootNixSystem>[0]) => Promise<NixSystemHandle>;
  _fetch?: typeof fetch;
}
export function createKernelService(opts: KernelServiceOptions = {}) {
  let handle: NixSystemHandle | null = null;
  // nix-wasm#10 option 3 (#66, nix-wasm#60 Phase 2): the /Ctl desktop-control
  // bridge rides AF_VSOCK (virtio-vsock) — the standard host↔guest socket. The
  // guest agent is `pcctl` (`pcctl open calc` / `notify` / `clipget` / `clipset`);
  // the host half is serveCtlVsock below. The bespoke 9P `aname` /Ctl mount it
  // replaced was retired once the guest agent shipped in a republished channel
  // image (mirroring how trans_cb was retired only after virtio-9p booted).
  /** @type {(() => void) | null} teardown for the vsock /Ctl listener */
  let ctlVsockStop: (() => void) | null = null;
  let guestTrayStop: (() => void) | null = null;
  /** @type {ReturnType<typeof createGuestAudioSink> | null} */
  let guestAudio: ReturnType<typeof createGuestAudioSink> | null = null;
  // Reverse 9P (issue #472): the guest's read-only 9P server (`ninepd`)
  // connects out over vsock and pc mounts the running guest's filesystem at
  // /Linux (removable volume — appears when ninepd dials in after boot, ejects
  // on drop/shutdown). Images without ninepd never connect → no mount.
  /** @type {(() => void) | null} teardown for the /Linux guest-fs listener */
  let guestFsStop: (() => void) | null = null;
  /** @type {Promise<NixSystemHandle> | null} */
  let bootPromise: Promise<NixSystemHandle> | null = null;
  /** Ended by a shutdown, for the start that is under way then. */
  let life = new AbortController();
  /** What is not said: from a shutdown on that Linux is ready, and after it
   *  nothing until the next start. Looks at the disk may still be under way. */
  let unsaid: "ready" | "all" | null = null;
  /** @type {{ id: string, detach(): void } | null} active vnet tap port for the guest NIC */
  let netPort: { id: string; detach(): void } | null = null;
  // Wayland: the resolved Greenfield compositor, held so the virtio_wl bridge's
  // sendOut can feed it (see the wayland option below). Pre-warmed at boot; stays
  // null until the ~12MB compositor loads.
  /** @type {WaylandCompositor | null} */
  let compositorReady: WaylandCompositor | null = null;
  // Wayland (Phase 4a): a dedicated hvc reserved for `launchGuestApp` so a
  // tray-picked guest GUI command never lands in a user's Terminal. Last index,
  // out of the user pool. Guest Sommelier (Wayland + X11) is inittab — this
  // console is not a daemon launcher. See `.claude/rules/linux.md`.
  // Allocated lazily on first ensureWaylandProxy(); -1 = not yet reserved.
  let wlConsoleVt = -1;
  /** @type {Promise<void> | null} idempotent host-compositor load, per boot. */
  let wlProxyPromise: Promise<void> | null = null;
  let nextConsole = 0;
  /** @type {number[]} freed console indices, reused before allocating new ones */
  const freeList: number[] = [];
  /** @type {Set<{ hangup(text?: string): void }>} live sessions, for shutdown hangup */
  const sessions: Set<{ hangup(text?: string): void }> = new Set();

  // #177: one persistent state disk, guarded across tabs. saveDisk() returns
  // incremental CBHD frames; linux-store appends them as a durable journal.
  let stateLock: ResourceLock | null = null;
  let activeMode: NixWasmMode | null = null;
  let ninepRootSession: NinePRootSession | null = null;
  let stopFirstStart: (() => void) | null = null;
  let stateDiskBytes = DEFAULT_STATE_DISK_BYTES;

  function resolveNinePRoot(): LinuxNinePRootOption {
    if (typeof opts.ninepRoot === "boolean") return { enabled: opts.ninepRoot };
    if (opts.ninepRoot) return opts.ninepRoot;
    return { enabled: isNinePRootEnabled() };
  }
  // True after a compatible guest boot export is observed. Disk progress is
  // persisted before this flips; installed metadata is committed only after
  // the export's matching final disk frame.
  let stateDiskInstalled = false;
  let installPollTimer: ReturnType<typeof setInterval> | null = null;
  let installPollInFlight = false;
  let lastGuestStatus: string | null = null;
  let guestConsoleTail = "";
  let guestBootDirHidden = false;
  let hostBaselineMirror: {
    manifest: BootMirrorManifest & { generation: number };
    vmlinux: Blob | ArrayBuffer | Uint8Array;
    initramfs: Blob | ArrayBuffer | Uint8Array;
    ready: boolean;
  } | null = null;
  let bootExportExpected: { kernelBytes: number; initramfsBytes: number } | null = null;
  let stopInstallStatus: (() => void) | null = null;
  /** Incremental frames that may not have reached durable storage yet. */
  let pendingDiskOverlays: Uint8Array[] = [];
  let autosaveTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();
  const reportBootProgress = (progress: LinuxBootProgress) => {
    if (unsaid === "all" || unsaid === progress.stage) return;
    try {
      opts.onBootProgress?.(progress);
    } catch {}
  };

  function rememberGuestStatus(text: string) {
    const line = lastGuestStatusLine(text);
    if (!line || line === lastGuestStatus) return;
    lastGuestStatus = line;
    initDbg({ guest: line });
    if (!stateDiskInstalled && activeMode) void reportInstallingProgress(activeMode);
  }

  function rememberGuestConsoleChunk(text: string) {
    const lines = (guestConsoleTail + text.replaceAll("\r", "\n")).split("\n");
    guestConsoleTail = lines.pop()?.slice(-2048) ?? "";
    for (const line of lines) rememberGuestStatus(line);
    const escape = String.fromCharCode(27);
    const printableTail = guestConsoleTail.replace(new RegExp(`${escape}\\[[0-9;]*m`, "g"), "");
    if (guestBootDirHidden && /root@[^:\n]+:[^\n]*# $/.test(printableTail)) {
      guestBootDirHidden = false;
      stopInstallStatus?.();
      stopInstallStatus = null;
      if (hostBaselineMirror) {
        hostBaselineMirror.ready = true;
        reportBootProgress({ stage: "saving", mode: activeMode ?? "mmu" });
        void persistStateDisk();
      } else {
        reportBootProgress({ stage: "ready", mode: activeMode ?? "mmu" });
      }
    }
  }

  function isBootExportPath(path: string) {
    return path.includes(`${linuxRoot()}/boot/`);
  }

  /** Says once for each published set which of its packages cannot be had. */
  async function sayPackagesGone(cacheBaseUrl: string) {
    const key = "yore.linux.packagesChecked";
    if (readLocalStorage(key) === cacheBaseUrl) return;
    const gone = await packagesGone(cacheBaseUrl, opts._fetch).catch(() => null);
    if (!gone) return;
    writeLocalStorage(key, cacheBaseUrl);
    if (!gone.length) return;
    notify(`No longer on the server: ${gone.join(", ")}`, { title: "Linux packages" });
  }

  async function reportInstallingProgress(mode: NixWasmMode) {
    const progress = await guestBootExportProgress(
      bootExportExpected ?? undefined,
      undefined,
      mode,
    );
    const written = progress.written;
    const inflight = liveWriteSizes()
      .filter((file) => isBootExportPath(file.path) && file.size > 0)
      .sort((a, b) => b.size - a.size);
    const file = inflight[0]?.path.split("/").pop();
    const payload = {
      written,
      expected: progress.expected,
      files: progress.files,
      liveWrites: liveWriteSizes(),
      detail: lastGuestStatus,
      file,
      copying: inflight.length > 0,
    };
    bootExportDbg(payload);
    initDbg(payload);
    reportBootProgress({
      stage: "installing",
      mode,
      written,
      total: progress.expected,
      detail: lastGuestStatus ?? undefined,
      file,
      copying: inflight.length > 0,
    });
  }

  function blobByteLength(value: Blob | ArrayBuffer | Uint8Array): number {
    return value instanceof Blob ? value.size : value.byteLength;
  }

  // pc (#141): tool-loading activity, so the Linux app can show a tray/toast
  // indicator while a big tool binary (nix.wasm ~16MB, clang.wasm ~57MB) is
  // fetched + compiled on its first exec. ONE slot — loads are effectively
  // serialized (you run a tool, wait, it's cached). `phase` is 'download' (real
  // bytes, from the closure store's lazy blob fetch) then 'preparing' (the opaque
  // stream+compile tail, closed by the host's on_module_cached). null = idle.
  /** @type {{ tool: string, loaded: number, total: number, phase: 'download'|'preparing' } | null} */
  let activity: LinuxActivity = null;
  /** @type {Set<(a: typeof activity) => void>} */
  const activityListeners: Set<(a: typeof activity) => void> = new Set();
  const emitActivity = () => {
    for (const cb of activityListeners) {
      try {
        cb(activity);
      } catch {}
    }
  };
  /** Subscribe to tool-load activity; fires immediately with the current state.
   *  @param {(a: typeof activity) => void} cb @returns {() => void} unsubscribe */
  function onActivity(cb: (a: typeof activity) => void): () => void {
    activityListeners.add(cb);
    cb(activity);
    return () => activityListeners.delete(cb);
  }
  // A streamed binary finished compiling+caching → close the indicator (only if
  // we're in the post-download 'preparing' tail; mid-build module caches, which
  // have no pending download, are a no-op here).
  const onCompiled = () => {
    if (activity && activity.phase === "preparing") {
      activity = null;
      emitActivity();
    }
  };

  function isBooted() {
    return handle != null;
  }

  function isStarting() {
    return bootPromise != null && handle == null;
  }

  /** How many hvc consoles user Terminal windows may bind — every console
   *  EXCEPT the one reserved for the Wayland control shell (the last index).
   *  Reserving it unconditionally (whether or not Wayland is in use yet) keeps a
   *  stable console layout: Terminal always gets 0..N-2, Wayland always N-1. */
  function userConsoleCount() {
    return handle ? Math.max(1, handle.consoleCount - 1) : 1;
  }

  /** Whether a free hvc console is available for a Terminal window. Lets the app
   *  avoid opening a dead window once all user consoles are in use. (Not booted
   *  yet → console 0 is free.) */
  function hasFreeConsole() {
    if (!handle) return true;
    return freeList.length > 0 || nextConsole < userConsoleCount();
  }

  function ensureBooted() {
    if (bootPromise) return bootPromise;
    const { signal: stopped } = life;
    unsaid = null;
    // The guest mounts the real pc VFS over 9P; the /Ctl desktop-control bridge
    // is a SEPARATE channel over vsock (see the vsock hook below), not a synthetic
    // mount on this VFS anymore. So the engine gets the VFS unwrapped.
    const baseVfs = opts.vfs || { ...vfs, mount: mountBackend };
    // Pre-warm Greenfield so the synchronous wayland bridge (below) has a
    // resolved compositor by the time the guest first speaks Wayland.
    getWaylandCompositor(waylandWindowHost)
      .then((c) => {
        compositorReady = c;
      })
      .catch(reportGuiUnavailable);
    const attempt = (async () => {
      const mode = opts.mode?.() ?? "mmu";
      reportBootProgress({ stage: "preparing", mode });
      const lock = await acquireResourceLock(LINUX_LOCK_NAME);
      if (!lock) {
        throw new Error("Linux is already running in another tab — close it before starting here.");
      }
      stateLock = lock;

      const ninepRootCfg = resolveNinePRoot();
      let state = ninepRootCfg.enabled ? null : await loadLinuxState(undefined, mode);
      stopped.throwIfAborted();
      // A preseeded installation pins the immutable image beneath its journal.
      // Resolve metadata first so channel updates never silently apply an old
      // writable delta to a different ext2 baseline.
      const ensureImage = opts._ensureLinuxImage ?? ensureLinuxImage;
      const requiredMinAbi = ninepRootCfg.enabled
        ? Math.max(ENGINE_ABI, NINEP_ROOT_MIN_ENGINE_ABI)
        : ENGINE_ABI;
      // A download goes on, and is there for the next start.
      const img = await unlessStopped(stopped, () =>
        ensureImage({
          mode,
          pinnedSource: state?.base,
          minAbi: requiredMinAbi,
          ...(ninepRootCfg.enabled
            ? {
                beforeDownload: (offer) =>
                  checkSystemOffered(offer, mode, { ...ninepRootCfg, fetchImpl: opts._fetch }),
              }
            : {}),
        }),
      );
      const resolvedImageAbi = img.imageAbi ?? img.stateBaseline?.source.minEngine;
      if (resolvedImageAbi != null) {
        checkImageAbi(resolvedImageAbi, { minAbi: requiredMinAbi });
      }

      let vmlinux = img.vmlinux;
      let initramfs = img.initramfs;
      let stateImage: Uint8Array | undefined;
      let bootCmdline: string | undefined;
      let ninepRootBoot: NinePRootBootOptions | undefined;
      let firstStart = false;

      if (ninepRootCfg.enabled) {
        const startSession = ninepRootCfg.startSession ?? startNinePRootSession;
        const nixCacheUrl = ninepRootCfg.nixCacheBaseUrl ?? img.nixCacheBaseUrl ?? undefined;
        ninepRootSession = await startSession({
          engine: mode,
          perArchStore: ninepRootCfg.perArchStore,
          nixCacheBaseUrl: nixCacheUrl,
          trustedPublicKeys: ninepRootCfg.trustedPublicKeys,
        });
        const systemPath = ninepRootCfg.system ?? img.stateBaseline?.systemPath;
        const session = ninepRootSession;
        firstStart = await unlessStopped(stopped, () =>
          prepareSystem(session, systemPath, nixCacheUrl, opts._fetch),
        );
        bootCmdline = ninepRootSession.buildCmdline({
          user: ninepRootCfg.user,
          host: ninepRootCfg.host,
          reset: ninepRootCfg.reset,
          system: systemPath,
        });
        ninepRootBoot = {
          root: ninepRootSession.rootChannel.port,
          rootCid: ninepRootSession.rootChannel.cid,
          nixStore: ninepRootSession.nixStoreChannel.port,
          nixStoreCid: ninepRootSession.nixStoreChannel.cid,
          rootTag: ninepRootSession.plan.root.tag,
          nixStoreTag: ninepRootSession.plan.nixStore.tag,
          nixStoreAname: ninepRootSession.plan.nixStore.aname,
          arch: ninepRootSession.plan.arch,
          msize: ninepRootSession.plan.root.msize,
          rootCacheMode: ninepRootSession.plan.root.cacheMode,
          nixStoreCacheMode: ninepRootSession.plan.nixStore.cacheMode,
          user: ninepRootCfg.user,
          host: ninepRootCfg.host,
          reset: ninepRootCfg.reset,
          system: systemPath,
        };
        stateDiskBytes = 0;
        stateDiskInstalled = true;
        activeMode = mode;
        guestBootDirHidden = false;
        hostBaselineMirror = null;
      } else {
        if (!state) {
          const diskBytes = img.stateBaseline?.diskBytes ?? DEFAULT_STATE_DISK_BYTES;
          const shortfall = await vfs.storageQuotaShortfall(diskBytes);
          if (shortfall)
            throw new Error(`Not enough storage for the Linux system disk (${shortfall}).`);
          state = {
            installed: false,
            diskBytes,
            base: img.stateBaseline?.source,
          };
          await saveLinuxState(state, undefined, mode);
        } else {
          const recovered = await recoverInterruptedLinuxInstall(state, undefined, mode);
          if (recovered !== state) {
            console.warn(
              `[linux] recovering interrupted ${mode.toUpperCase()} install with no durable state disk`,
            );
            state = recovered;
          }
          // An interrupted legacy seed has no usable installed sectors. When a
          // preseeded image is available, discard only that incomplete journal
          // and restart from the verified baseline. Installed zero-based disks
          // remain legacy forever and are never rebased.
          if (!state.installed && !state.base && img.stateBaseline) {
            await deleteStateDiskOverlay(undefined, mode);
            state = {
              installed: false,
              diskBytes: img.stateBaseline.diskBytes,
              base: img.stateBaseline.source,
            };
            await saveLinuxState(state, undefined, mode);
          } else if (state.installed && !state.base && img.stateBaseline) {
            // An earlier commit dropped `base` after first activation. Re-pin the
            // current image so rematerialize applies the preseeded ext2 under the
            // incremental journal instead of replaying dirties onto zeros.
            state = { ...state, base: img.stateBaseline.source };
            await saveLinuxState(state, undefined, mode);
          }
        }
        if (state.base) {
          if (!img.stateBaseline || img.stateBaseline.source.id !== state.base.id) {
            throw new Error(
              "The Linux system baseline is missing or does not match this installation. " +
                "Restore the pinned image or use Reset Linux.",
            );
          }
        }
        const resolvedState = state;
        stateDiskBytes = resolvedState.diskBytes;
        stateDiskInstalled = resolvedState.installed;
        activeMode = mode;
        reportBootProgress({ stage: "restoring", mode, installed: resolvedState.installed });
        stateImage = await materializeStateDiskImage(
          resolvedState.diskBytes,
          undefined,
          mode,
          resolvedState.base ? img.stateBaseline : undefined,
          resolvedState.base
            ? (written, total) => {
                reportBootProgress({
                  stage: "restoring",
                  mode,
                  installed: resolvedState.installed,
                  written,
                  total,
                });
              }
            : undefined,
        );
        stopped.throwIfAborted();
        await advertiseGuestBootDurability();

        // A published guest exports the shared compatibility handoff only after
        // activation. Import it once, then use the selected mode's namespaced
        // current pointer; never cross-boot an MMU kernel as NOMMU (or vice versa).
        // Import a legacy guest export before another memory mode can reuse its
        // generation number, then boot only from this mode's durable namespace.
        await archiveGuestBootMirror(mode, undefined, true);
        const mirror = await loadBootMirror(undefined, mode);
        const mirrorMode = mirror?.manifest?.mode ?? state.bootMode;
        if (
          mirror &&
          state.installed &&
          mirrorMode === mode &&
          mirror.manifest?.kernelAbi === ENGINE_ABI &&
          Number.isInteger(mirror.manifest.generation) &&
          (mirror.manifest.generation as number) >= 1
        ) {
          vmlinux = new Blob([mirror.vmlinux], { type: "application/wasm" });
          initramfs = new Blob([mirror.initramfs], { type: "application/gzip" });
          await writeBootSelection(mirror.manifest, undefined, mode);
        } else {
          await writeBootSelection(null, undefined, mode);
        }
        const baseline = img.stateBaseline;
        const pinnedBaseline = !!baseline && !!state.base && baseline.source.id === state.base.id;
        const baselineMatchesState =
          pinnedBaseline &&
          state.generation === baseline.generation &&
          state.systemPath === baseline.systemPath;
        const mirrorMatchesState =
          !!mirror?.manifest &&
          state.installed &&
          mirror.manifest.mode === mode &&
          mirror.manifest.generation === state.generation &&
          mirror.manifest.system === state.systemPath &&
          mirror.manifest.kernelAbi === ENGINE_ABI;
        // The current MMU guest blocks init while it copies 50+ MiB back over
        // software-MMU 9P, even though this host already owns those boot blobs.
        // Hide only the boot export directory during startup. Reveal it at the
        // shell prompt so later in-guest generation changes can still export.
        // A rollback must see selected.json and synchronize its guest profile.
        guestBootDirHidden =
          mode === "mmu" &&
          !state.pendingProfileSwitch &&
          ((pinnedBaseline && !state.installed) || baselineMatchesState || mirrorMatchesState);
        hostBaselineMirror =
          guestBootDirHidden && !state.installed && baseline
            ? {
                manifest: {
                  kernelAbi: resolvedImageAbi ?? ENGINE_ABI,
                  generation: baseline.generation,
                  system: baseline.systemPath,
                  mode,
                },
                vmlinux: img.vmlinux,
                initramfs: img.initramfs,
                ready: false,
              }
            : null;
      }
      const guestVfs = guestBootDirHidden
        ? {
            ...baseVfs,
            stat: (path: string) =>
              guestBootDirHidden && path === linuxBootDir()
                ? Promise.resolve(null)
                : baseVfs.stat(path),
          }
        : baseVfs;
      bootExportExpected = {
        kernelBytes: blobByteLength(vmlinux),
        initramfsBytes: blobByteLength(initramfs),
      };
      const bootInstalled = ninepRootCfg.enabled ? true : Boolean(state?.installed);
      stopped.throwIfAborted();
      reportBootProgress({ stage: "starting", mode, installed: bootInstalled });
      // Turn a kernel-worker death during boot into a real, surfaced error. The
      // vendored kernel-host's worker.onerror can only see a detail-less
      // ErrorEvent (blob-URL module worker) — it logs an opaque "[object Event]"
      // and the boot promise would otherwise hang forever. It ALSO forwards the
      // event through onLog as "[worker error] <detail>", so we watch that and
      // reject the boot, which surfaces in the Terminal tab that awaited it.
      let bootDone = false;
      let bootAborted = false;
      guestConsoleTail = "";
      /** @type {(e: Error) => void} */
      let rejectBoot: (e: Error) => void = (): void => {};
      const bootFailed = new Promise<never>((_resolve, reject) => {
        rejectBoot = reject;
      });
      const kernelDebug = readLocalStorage("yore.linux.kernelDebug") === "1";
      const boot = opts._bootNixSystem ?? bootNixSystem;
      const booted: Promise<NixSystemHandle> = boot({
        vmlinux,
        initramfs,
        cmdline: bootCmdline,
        squashfs: ninepRootCfg.enabled ? undefined : img.squashfs,
        stateDisk: stateImage
          ? {
              image: stateImage,
              onDirty: () => {
                scheduleDiskAutosave();
              },
            }
          : undefined,
        ninepRoot: ninepRootBoot,
        nixCacheBaseUrl: ninepRootCfg.enabled
          ? (ninepRootCfg.nixCacheBaseUrl ?? img.nixCacheBaseUrl ?? undefined)
          : (img.nixCacheBaseUrl ?? undefined),
        vfs: ninePVfs({ openReadSource, ...guestVfs }, (text) => {
          notify(text, { title: "Linux", timeout: 8000 });
        }),
        onLog: (t) => {
          if (kernelDebug || getDevHook("__linuxWlDebug")) {
            console.debug("[linux-kernel]", t);
          }
          if (bootAborted) return;
          if (typeof t === "string") rememberGuestStatus(t);
          if (!bootDone && typeof t === "string" && t.startsWith("[worker error]")) {
            rejectBoot(
              new Error("Linux kernel worker crashed during boot — " + t.slice(15).trim()),
            );
          }
        },
        onModuleCached: onCompiled,
        wayland: {
          sendOut: (clientId, buffer, fds) => {
            const c = compositorReady;
            if (!c) {
              console.warn("[linux] wayland OUT before compositor ready; dropping");
              return;
            }
            try {
              c.feedFromGuest(clientId, buffer, fds);
            } catch (e) {
              console.error("[linux] wayland feedFromGuest failed", e);
            }
          },
          onClose: (clientId) => {
            try {
              compositorReady?.destroyGuestClient(clientId);
            } catch (e) {
              console.error("[linux] wayland onClose failed", e);
            }
          },
          // A copy out of the guest: what it wrote into the pipe the
          // compositor handed it, then the pipe's end.
          onPipeData: (pipe, bytes) => compositorReady?.hostPipeData(pipe, bytes),
          onPipeClose: (pipe) => compositorReady?.hostPipeClose(pipe),
        },
        // nix-wasm#10 option 3: the AF_VSOCK /Ctl bridge — the sole /Ctl transport.
        // Listen on CTL_PORT for the guest agent's (`pcctl`) stream and run the
        // desktop seams (open/clipboard/notify) over it. Wired whenever the app
        // injects its seams; the guest connects via `pcctl` when it wants to drive
        // the desktop.
        vsock: {
          onReady: (device) => {
            if (bootAborted) return;
            if (opts.ctl) {
              try {
                ctlVsockStop = serveCtlVsock(device, opts.ctl);
              } catch (e) {
                console.error("[linux] vsock /Ctl serve failed", e);
              }
            }
            // /Linux guest-fs mount (issue #472) — mounts into the same VFS
            // the engine serves to the guest (the real js/vfs in production).
            try {
              guestFsStop = serveGuestFs(device, { vfs: baseVfs });
            } catch (e) {
              console.error("[linux] guest fs serve failed", e);
            }
            try {
              guestTrayStop = serveGuestTray(device, undefined, undefined, undefined, (x, y) =>
                compositorReady?.expectTrayPopup(x, y),
              );
            } catch (e) {
              console.error("[linux] guest tray serve failed", e);
            }
          },
        },
        // nix-wasm#145: the guest's virtio-snd sound card. Attach the
        // AudioWorklet PCM sink (sdk/lib/linux/internal/guest-audio.js) so guest ALSA sound
        // (libcanberra game events, aplay) plays through the desktop's shared
        // audio context + master gain. Everything downstream is lazy — the
        // AudioContext/worklet only spin up on the first PCM the guest plays.
        snd: {
          onReady: (device) => {
            if (bootAborted) return;
            try {
              guestAudio = createGuestAudioSink();
              device.setSink(guestAudio.sink);
            } catch (e) {
              console.error("[linux] guest audio sink failed", e);
            }
          },
        },
      });
      // If [worker error] fails the boot first, a later bootNixSystem rejection
      // must not surface as an unhandled rejection (→ global error handler),
      // and a late resolution must tear down its port adapters cleanly.
      booted.then(
        (late) => {
          if (bootAborted) late.kill();
        },
        () => {},
      );
      let h: NixSystemHandle;
      try {
        h = await unlessStopped(stopped, () => Promise.race([booted, bootFailed]));
      } catch (err) {
        bootAborted = true;
        throw err;
      }
      bootDone = true; // boot settled — later per-task worker errors aren't boot failures
      handle = h;
      // Wayland Phase 4f: wire the SINGLE async server→guest IN sink. EVERY event
      // Greenfield emits — replies, configure, pointer/keyboard, frame callbacks,
      // wl_buffer.release, and server→client fds (the keymap) — goes over the IN
      // vring + IRQ via the boot handle's `pushIn`, which wakes the parked guest.
      const wire = (c: WaylandCompositor) => {
        c.setPushIn((clientId, bytes, fds) => {
          h.pushIn(Number(clientId) >>> 0, bytes, fds);
        });
        // A paste into the guest: the compositor writes the guest's pipe.
        c.setGuestPipes({
          write: (pipe, bytes) => h.pipeWrite?.(pipe, bytes),
          close: (pipe) => h.pipeClose?.(pipe),
        });
      };
      if (compositorReady && typeof h.pushIn === "function") {
        wire(compositorReady);
      } else {
        // Compositor may resolve slightly after boot; install when it's ready.
        getWaylandCompositor(waylandWindowHost)
          .then((c) => {
            if (typeof h.pushIn === "function") wire(c);
          })
          .catch(() => {});
      }
      // vnet: attach the guest virtio-net NIC to the virtual network bridge.
      // Bring the LAN up with the guest, but transiently (persist:false) so a
      // guest launch doesn't overwrite the user's saved enabled-preference —
      // that's owned by the TCP/IP control panel and restored at boot.
      if (h.net) {
        // Best-effort: a vnet/tcpip init failure must degrade to "no guest
        // network", never reject bootPromise (which would look like a boot fail).
        try {
          if (!vnet.isEnabled())
            await unlessStopped(stopped, () => vnet.enable({ persist: false }));
          // Optional frame trace at the guest-NIC boundary (off unless
          // localStorage["yore.linux.netDebug"]="1"); see sdk/lib/linux/internal/net-debug.ts.
          // setLinkUp still targets the real device, so call it on h.net below.
          netPort = vnet.addPort(wrapNetForDebug(h.net), {
            mac: "52:54:00:cb:00:02",
          });
          h.net.setLinkUp(vnet.isEnabled());
        } catch (e) {
          stopped.throwIfAborted();
          console.warn("[linux] vnet attach failed — guest will have no network:", e);
          h.net.setLinkUp(false);
        }
        // Reaching the internet (nix substituting from nix-wasm.cachix.org over
        // its own TCP/IP, nix-wasm#82) is handled by the network stack itself:
        // the first off-LAN name lookup pops a one-time "Connect to the Internet?"
        // consent prompt and brings wan0 up (sdk/system/vnet/internal — on-demand dial, shared by
        // every guest). Nothing Linux-specific to do here.
      }
      stopped.throwIfAborted();
      if (!ninepRootCfg.enabled) startDiskAutosave();
      if (firstStart && ninepRootSession) {
        stopFirstStart = followFirstStart(ninepRootSession, {
          onUp: () => {
            reportBootProgress({ stage: "ready", mode });
          },
          onTrouble: async (message, closed) => {
            const again = await opts.onStartTrouble?.(message, closed);
            if (!again || closed.aborted) return;
            await shutdown();
            await ensureBooted();
          },
        });
      } else if (bootInstalled && !guestBootDirHidden) reportBootProgress({ stage: "ready", mode });
      if (img.nixCacheBaseUrl) void sayPackagesGone(img.nixCacheBaseUrl);
      if (!bootInstalled || guestBootDirHidden) {
        try {
          const dec = new TextDecoder();
          stopInstallStatus = h.console(0).onData((bytes: Uint8Array) => {
            rememberGuestConsoleChunk(dec.decode(bytes, { stream: true }));
          });
        } catch {}
        if (!bootInstalled) void reportInstallingProgress(mode);
      }
      return h;
    })();
    const guarded = attempt.catch(async (error: unknown) => {
      // The shutdown that ended it waits for this, then clears up and says so.
      if (stopped.aborted) throw new LinuxStoppedError();
      const mode = activeMode ?? opts.mode?.() ?? "mmu";
      reportBootProgress({
        stage: "error",
        mode,
        message: error instanceof Error ? error.message : String(error),
      });
      stopDiskAutosave();
      try {
        await ninepRootSession?.dispose();
      } catch {}
      ninepRootSession = null;
      activeMode = null;
      stateDiskInstalled = false;
      guestBootDirHidden = false;
      hostBaselineMirror = null;
      try {
        await stateLock?.release();
      } catch {}
      stateLock = null;
      if (bootPromise === guarded) bootPromise = null;
      throw error;
    });
    bootPromise = guarded;
    return guarded;
  }

  function scheduleDiskAutosave() {
    if (!handle?.saveDisk) return;
    // During first install, the 30s interval bounds progress loss and the boot
    // manifest poll performs the final commit. Quiet gaps in a large seed copy
    // must not create extra overlapping journal snapshots: those redundant
    // frames can exhaust browser quota when both MMU modes are installed.
    if (!stateDiskInstalled) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void persistStateDisk();
    }, DISK_AUTOSAVE_DEBOUNCE_MS);
  }

  function startDiskAutosave() {
    stopDiskAutosave();
    if (!handle?.saveDisk) return;
    // An incomplete first install has no bootable metadata and safely reseeds
    // after interruption. Keep its dirties in the shared image until the guest
    // exports a boot manifest or the pinned-baseline shell prompts, then persist
    // one final ordered frame. Periodic
    // snapshots here used to queue hundreds of MiB behind that final commit.
    autosaveTimer = setInterval(() => {
      if (stateDiskInstalled) void persistStateDisk();
    }, DISK_AUTOSAVE_MS);
    installPollTimer = setInterval(() => void pollInstallDurability(), INSTALL_DURABILITY_POLL_MS);
    void pollInstallDurability();
  }

  async function pollInstallDurability() {
    if (installPollInFlight) return;
    installPollInFlight = true;
    try {
      const mode = activeMode;
      // Poll the 9P boot handoff without packing block deltas every 500ms.
      // Once the mirror exists, the ordinary serialized flush captures the
      // final disk delta and commits installed metadata last.
      if (!mode) return;
      if (!stateDiskInstalled) await reportInstallingProgress(mode);
      const manifest = await guestBootExportManifest(mode);
      if (!manifest) return;
      const current = await loadLinuxState(undefined, mode);
      const currentMatches =
        current?.installed &&
        current.bootMode === mode &&
        current.generation === manifest.generation &&
        current.kernelAbi === ENGINE_ABI &&
        current.systemPath === manifest.system;
      if (
        currentMatches &&
        !current.pendingProfileSwitch &&
        (await guestBootCommitMatches(manifest))
      )
        return;
      reportBootProgress({ stage: "saving", mode });
      await persistStateDisk();
    } finally {
      installPollInFlight = false;
    }
  }

  function stopDiskAutosave() {
    if (autosaveTimer) clearInterval(autosaveTimer);
    autosaveTimer = null;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = null;
    if (installPollTimer) clearInterval(installPollTimer);
    installPollTimer = null;
  }

  /** Once activation has exported the compatibility handoff, archive it under
   * its memory mode. This makes the next cold boot safe across mode switches. */
  async function prepareBootMirrorState() {
    const mode = activeMode;
    if (!mode) return null;
    // The guest copies manifest.json last. Read that tiny commit marker here;
    // archiving the 50+ MiB boot blobs is deliberately outside the critical
    // disk+metadata transaction below.
    const manifest = await guestBootExportManifest(mode);
    if (!manifest || manifest.kernelAbi !== ENGINE_ABI || manifest.mode !== mode) return null;
    const current = await loadLinuxState(undefined, mode);
    if (
      current?.installed &&
      current.bootMode === mode &&
      current.generation === manifest.generation &&
      current.kernelAbi === ENGINE_ABI &&
      current.systemPath === manifest.system
    ) {
      stateDiskInstalled = true;
      if (!current.pendingProfileSwitch && (await guestBootCommitMatches(manifest))) return null;
      return {
        manifest,
        state: current.pendingProfileSwitch
          ? commitInstalledLinuxState(current, {
              bootMode: mode,
              diskBytes: current.diskBytes,
              generation: manifest.generation,
              kernelAbi: manifest.kernelAbi,
              systemPath: manifest.system,
            })
          : current,
      };
    }
    stateDiskInstalled = true;
    return {
      manifest,
      state: commitInstalledLinuxState(current, {
        bootMode: mode,
        diskBytes: current?.diskBytes ?? stateDiskBytes,
        generation: manifest.generation,
        kernelAbi: manifest.kernelAbi,
        systemPath: manifest.system,
      }),
    };
  }

  /** Serialize worker snapshots and append each incremental CBHD frame. */
  function persistStateDisk(): Promise<void> {
    flushing = flushing.then(persistStateDiskBody, persistStateDiskBody);
    return flushing;
  }

  function captureStateDiskDelta(): Uint8Array[] {
    // Persist progress even before first activation. The 30s cadence bounds
    // how much of a long seed copy is exposed to an abrupt reload; the final
    // quiet-period flush commits the boot metadata only after its last frame.
    const disk = handle?.saveDisk?.() ?? null;
    if (disk?.byteLength) pendingDiskOverlays.push(disk);
    return pendingDiskOverlays.slice();
  }

  async function persistStateDiskBody(): Promise<void> {
    const h = handle;
    const mode = activeMode;
    if (!h?.saveDisk || !mode || ninepRootSession) return;
    try {
      // Activation may have completed since the previous autosave. Prepare the
      // installed metadata, but commit it only after every matching disk frame
      // is durable. A page reload may terminate this async flush at any await;
      // state.json must never claim an installed system whose disk is missing.
      const preparedInstall = await prepareBootMirrorState();
      const hostInstall = !preparedInstall && hostBaselineMirror?.ready ? hostBaselineMirror : null;
      const pending = captureStateDiskDelta();
      const total = pending.reduce((bytes, overlay) => bytes + overlay.byteLength, 0);
      let written = 0;
      if (preparedInstall || hostInstall)
        reportBootProgress({ stage: "saving", mode, written, total });
      for (const overlay of pending) {
        await appendStateDiskOverlay(overlay, undefined, mode, (frameWritten) => {
          if (preparedInstall || hostInstall) {
            reportBootProgress({
              stage: "saving",
              mode,
              written: written + frameWritten,
              total,
            });
          }
        });
        written += overlay.byteLength;
        if (pendingDiskOverlays[0] === overlay) pendingDiskOverlays.shift();
      }
      if (preparedInstall) {
        await saveLinuxState(preparedInstall.state, undefined, mode);
        await acknowledgeGuestBootExport(preparedInstall.manifest);
        reportBootProgress({ stage: "ready", mode });
        // The legacy guest handoff remains bootable if unload interrupts this
        // large archival copy. The next boot imports it before selection.
        await archiveGuestBootMirror(mode);
      } else if (hostInstall) {
        // The pinned preseeded image already contains this generation's boot
        // payloads. Commit them directly after the guest reaches a shell and
        // its state-disk delta is durable; no 9P round trip through the MMU.
        await writeBootMirror({
          generation: hostInstall.manifest.generation,
          vmlinux: hostInstall.vmlinux,
          initramfs: hostInstall.initramfs,
          manifest: hostInstall.manifest,
          updateState: false,
        });
        const current = await loadLinuxState(undefined, mode);
        await saveLinuxState(
          commitInstalledLinuxState(current, {
            bootMode: mode,
            diskBytes: stateDiskBytes,
            generation: hostInstall.manifest.generation,
            kernelAbi: hostInstall.manifest.kernelAbi,
            systemPath: hostInstall.manifest.system,
          }),
          undefined,
          mode,
        );
        stateDiskInstalled = true;
        hostBaselineMirror = null;
        if (installPollTimer) clearInterval(installPollTimer);
        installPollTimer = null;
        reportBootProgress({ stage: "ready", mode });
      }
    } catch (error) {
      console.error("[linux] state disk flush failed", error);
      reportBootProgress({
        stage: "error",
        mode,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** pagehide cannot wait: snapshot synchronously before the first await, then
   * start the crash-safe IndexedDB commit while the unload turn is still live. */
  function flushCachedDiskOnPageHide() {
    if (ninepRootSession) return;
    captureStateDiskDelta();
    void persistStateDisk();
  }

  /**
   * Boot the kernel if needed, then bind the next free hvc console as a
   * TerminalSession. Throws if every console is already in use.
   *
   * Phase 4d: pre-warms the host compositor (Greenfield). Guest Sommelier and
   * the login-shell env are image-owned (inittab + /etc/profile) — this must
   * not type into the console. See `.claude/rules/linux.md`.
   *
   * @returns {Promise<{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }>}
   */
  async function openConsole(): Promise<{
    write(b: Uint8Array | string): void;
    onData(cb: (b: Uint8Array) => void): () => void;
    resize(c: number, r: number): void;
    kill(): void;
  }> {
    const h = await ensureBooted();
    let vt;
    if (freeList.length) vt = freeList.pop() as number;
    else if (nextConsole < userConsoleCount()) vt = nextConsole++;
    else throw new Error(`Linux: all ${String(userConsoleCount())} terminals are already open`);

    const session: NixConsoleSession = makeConsoleSession(h.console(vt), {
      // Closing a window frees its console for reuse; the kernel stays running.
      // Reset the freed console so the next tenant starts clean: Ctrl-D (EOF)
      // makes the shell exit — inittab respawns a fresh /bin/sh on that hvc —
      // and reset() drops any buffered output before returning it to the pool.
      onKill: () => {
        sessions.delete(session);
        try {
          const c = h.console(vt);
          c.write("\x04");
          c.reset();
        } catch {}
        freeList.push(vt);
      },
    });
    sessions.add(session);

    // Phase 4d — pre-warm Greenfield. Guest daemons/env are image-owned.
    ensureWaylandProxy().catch(reportGuiUnavailable);

    return session;
  }

  // --- Wayland (Phase 4a): host compositor + launch guest GUI apps ------------
  //
  // Guest Sommelier (`--parent` and `-X`) is inittab (nix-wasm `userspace/init.nix`).
  // Login-shell env is `/etc/profile` + `environment.variables` (system.nix).
  // This function loads Greenfield and reserves the control console for
  // `launchGuestApp`. It must not type env or daemons onto an hvc.
  // `.claude/rules/linux.md`.
  // A host that cannot run the compositor (the native desktop has no page for
  // Greenfield) refuses GUI windows by name; say so once, not per console.
  let guiUnavailableReported = false;
  function reportGuiUnavailable(e: unknown) {
    if (guiUnavailableReported) return;
    guiUnavailableReported = true;
    console.warn("[linux] guest GUI windows unavailable:", e instanceof Error ? e.message : e);
  }
  function ensureWaylandProxy() {
    if (wlProxyPromise) return wlProxyPromise;
    wlProxyPromise = (async () => {
      const h = await ensureBooted();
      // Reserve the control console (last index) on first use.
      if (wlConsoleVt < 0) wlConsoleVt = h.consoleCount - 1;
      // Greenfield (~12MB) must be loaded before a client speaks Wayland; the
      // boot pre-warm started it, so await the resolved instance here.
      if (!compositorReady) {
        compositorReady = await getWaylandCompositor(waylandWindowHost);
      }
    })().catch((e: unknown) => {
      // Reset so a later attempt can retry (e.g. transient compositor load fail).
      wlProxyPromise = null;
      throw e;
    });
    return wlProxyPromise;
  }

  /**
   * M2: launch a guest GUI app from the pc UI. Ensures Greenfield is loaded,
   * then runs the client in a detached SUBSHELL on the control console — its
   * toplevel surfaces appear as yore-windows (the compositor maps them). The
   * login shell on that console already has DISPLAY / WAYLAND_DISPLAY from
   * the guest image; do not prefix env here.
   *
   * `( cmd & )` (not a bare `cmd &`) reparents the client to init: when the user
   * closes its window (→ xdg_toplevel.close → the client exits) it's reaped by
   * init instead of becoming a defunct zombie under the idle launcher shell,
   * which never gets a prompt cycle to reap its own background jobs.
   * @param {string} cmd  guest command line, e.g. "wl-eyes" (already on PATH).
   */
  async function launchGuestApp(cmd: string) {
    await ensureWaylandProxy();
    const h = handle;
    if (!h) throw new Error("Linux: kernel not booted");
    h.console(wlConsoleVt).write(`( ${cmd} & )\n`);
  }

  /** Tear the kernel down after flushing the persistent state disk.
   *  Tabs still attached to a console get a final "[Linux has shut down]"
   *  notice (hangup) — the windows are the Terminal app's, so they stay open. */
  async function shutdown({ releaseLock = true }: { releaseLock?: boolean } = {}) {
    unsaid = "ready";
    life.abort(new LinuxStoppedError());
    life = new AbortController();
    // A start that is under way ends at its next step, before anything it holds
    // is given up here.
    await bootPromise?.catch(() => undefined);
    stopDiskAutosave();
    const h = handle;
    const stoppedMode = bootPromise ? (activeMode ?? opts.mode?.() ?? "mmu") : null;
    const usingNinePRoot = ninepRootSession != null;
    if (h && stateDiskInstalled && !usingNinePRoot) {
      try {
        // saveDisk() sees virtio sectors, not Linux's still-dirty page cache.
        // Flush the guest first so profile/package/home mutations become block
        // writes before the host snapshots the incremental disk journal.
        await syncGuestFilesystems(h.console(h.consoleCount - 1));
      } catch (error) {
        // A wedged guest must remain force-stoppable. Keep the old best-effort
        // shutdown behavior, but make the durability loss visible.
        console.warn("[linux] guest filesystem sync failed; forcing shutdown", error);
      }
      // The sync itself raises blk-dirty notifications; cancel the debounce it
      // scheduled and capture those sectors in the explicit shutdown flush.
      stopDiskAutosave();
    }
    if (!usingNinePRoot) {
      await persistStateDisk();
    }
    // (hangup → kill → onKill deletes the entry; deleting the CURRENT entry
    // during Set iteration is safe per spec)
    for (const s of sessions) s.hangup();
    sessions.clear();
    try {
      ctlVsockStop?.();
    } catch {}
    ctlVsockStop = null;
    try {
      guestTrayStop?.();
    } catch {}
    guestTrayStop = null;
    try {
      guestAudio?.stop();
    } catch {}
    guestAudio = null;
    try {
      guestFsStop?.(); // unlisten + eject /Linux
    } catch {}
    guestFsStop = null;
    netPort?.detach();
    netPort = null;
    try {
      stopInstallStatus?.();
    } catch {}
    stopInstallStatus = null;
    lastGuestStatus = null;
    guestConsoleTail = "";
    guestBootDirHidden = false;
    hostBaselineMirror = null;
    bootExportExpected = null;
    stopFirstStart?.();
    stopFirstStart = null;
    handle?.kill();
    handle = null;
    try {
      await ninepRootSession?.dispose();
    } catch {}
    ninepRootSession = null;
    bootPromise = null;
    nextConsole = 0;
    freeList.length = 0;
    wlConsoleVt = -1;
    wlProxyPromise = null;
    compositorReady = null;
    activeMode = null;
    stateDiskInstalled = false;
    pendingDiskOverlays = [];
    if (stoppedMode) reportBootProgress({ stage: "stopped", mode: stoppedMode });
    unsaid = "all";
    if (activity) {
      activity = null;
      emitActivity();
    }
    if (releaseLock) {
      const lock = stateLock;
      try {
        await lock?.release();
      } catch {}
      if (stateLock === lock) stateLock = null;
    }
  }

  /** Factory reset: wipe the installed disk and boot mirror (or `appDataFolder("linux")`
   *  when 9P root mode is enabled) after shutdown. */
  async function resetLinux(resetOpts: { keepHome?: boolean } = {}) {
    let lock = stateLock;
    if (!lock) {
      lock = await acquireResourceLock(LINUX_LOCK_NAME);
      if (!lock) {
        throw new Error("Linux is already running in another tab — close it before resetting.");
      }
      stateLock = lock;
    }
    try {
      // Keep the cross-tab lock while the disposable disk databases and their
      // VFS commit manifests are removed. A contender must not cold-boot in
      // the gap between shutdown and reset.
      await shutdown({ releaseLock: false });
      const ninepRootCfg = resolveNinePRoot();
      if (ninepRootCfg.enabled) {
        const resetVfs = ninepRootCfg.resetVfs ?? opts.vfs ?? vfs;
        const deleteHome = !resetOpts.keepHome;
        await resetLinuxNinePRoot(resetVfs, {
          rootPath: engineRootHostPath("mmu"),
          deleteHome,
          preserveNames: ["home", "root"],
        });
        await resetLinuxNinePRoot(resetVfs, {
          rootPath: engineRootHostPath("nommu"),
          deleteHome,
          preserveNames: ["home", "root"],
        });
        await resetLinuxNinePRoot(resetVfs, {
          rootPath: nixStoreHostPath("wasm32-linux"),
          deleteHome: true,
        });
        if (!ninepRootCfg.resetVfs && !opts.vfs) {
          await purgeNinePRootSubtree({
            subPath: "/mmu",
            deleteRoot: deleteHome,
            preserveNames: deleteHome ? [] : ["home", "root"],
          });
          await purgeNinePRootSubtree({
            subPath: "/nommu",
            deleteRoot: deleteHome,
            preserveNames: deleteHome ? [] : ["home", "root"],
          });
          await purgeNinePRootSubtree({
            subPath: nixStoreGuestSubPath("wasm32-linux"),
            deleteRoot: true,
          });
        }
      } else {
        await resetLinuxState(resetOpts);
      }
    } finally {
      try {
        await lock.release();
      } catch {}
      if (stateLock === lock) stateLock = null;
    }
  }

  /** Shut down, then select the previous compatible installed generation. */
  async function rollbackLinux() {
    let lock = stateLock;
    if (!lock) {
      lock = await acquireResourceLock(LINUX_LOCK_NAME);
      if (!lock) {
        throw new Error("Linux is already running in another tab — close it before rolling back.");
      }
      stateLock = lock;
    }
    try {
      // Keep the cross-tab disk lock across shutdown and the bootloader writes.
      // Otherwise another tab can cold-boot while current/state/selected are only
      // partially synchronized to the previous generation.
      await shutdown({ releaseLock: false });
      const mode = opts.mode?.() ?? "mmu";
      const ninepRootCfg = resolveNinePRoot();
      if (ninepRootCfg.enabled) {
        return await rollbackNinePRootGeneration(mode, {
          perArchStore: ninepRootCfg.perArchStore,
          startSession: ninepRootCfg.startSession,
          kernelAbi: ENGINE_ABI,
        });
      }
      return await rollbackBootGeneration({
        mode,
        kernelAbi: ENGINE_ABI,
      });
    } finally {
      try {
        await lock.release();
      } catch {}
      if (stateLock === lock) stateLock = null;
    }
  }

  return {
    ensureBooted,
    openConsole,
    shutdown,
    resetLinux,
    rollbackLinux,
    flushCachedDiskOnPageHide,
    isBooted,
    isStarting,
    hasFreeConsole,
    onActivity,
    ensureWaylandProxy,
    applicationsDir: () => "/Linux/run/current-system/sw/share/applications",
    launchGuestApp,
  };
}

export function createLinuxService(
  opts: KernelServiceOptions & { engine: () => LinuxEngineChoice },
): LinuxKernelService {
  return selectLinuxService(opts.engine, (choice) => {
    if (choice === "debian") return createUnkernelService(opts);
    const kernel = createKernelService({
      ...opts,
      mode: () => choice,
    });
    return {
      ...kernel,
      ensureBooted: async () => {
        await kernel.ensureBooted();
      },
      openConsole: () => kernel.openConsole(),
      reset: ({ deleteHome }) => kernel.resetLinux({ keepHome: !deleteHome }),
      rollback: async () => ({ generation: (await kernel.rollbackLinux()).generation }),
    };
  });
}
