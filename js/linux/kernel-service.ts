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
} from "../../vendor/linux-wasm/runtime/index.js";
import { serveCtlVsock } from "../guest-ctl/vsock.ts";
import type { CtlSeams } from "../guest-ctl/protocol.ts";
import { createGuestAudioSink } from "./guest-audio.ts";
import { serveGuestFs } from "./guest-fs.ts";
import { syncGuestFilesystems } from "./guest-sync.ts";
import { getWaylandCompositor, type WaylandCompositor } from "./wayland-compositor.ts";
import * as vfs from "../vfs/index.ts";
import * as vnet from "../vnet/index.ts";
import { wrapNetForDebug } from "./net-debug.ts";
import { ensureLinuxImage } from "../packages/linux-channel.ts";
import type { LinuxMode } from "./mode.ts";
import { getDevHook } from "../../sdk/platform/dev-hooks.ts";
import { acquireResourceLock, type ResourceLock } from "../resource-lock.ts";
import {
  DEFAULT_STATE_DISK_BYTES,
  LINUX_LOCK_NAME,
  archiveGuestBootMirror,
  appendStateDiskOverlay,
  loadBootMirror,
  loadLinuxState,
  materializeStateDiskImage,
  rollbackBootGeneration,
  resetLinuxState,
  saveLinuxState,
  writeBootSelection,
} from "./linux-store.ts";

const DISK_AUTOSAVE_MS = 30_000;
const DISK_AUTOSAVE_DEBOUNCE_MS = 5_000;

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
  pushIn(clientId: number, bytes: Uint8Array, fds?: Uint8Array[]): void;
  net?: NixNetDevice;
  saveDisk?(): Blob | null;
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

/**
 * @param {{ vfs?: { mount: Function, unmount: Function }, ctl?: CtlSeams, mode?: () => LinuxMode }} [opts]
 */
export function createKernelService(
  opts: {
    vfs?: { mount: Function; unmount: Function };
    ctl?: CtlSeams;
    mode?: () => LinuxMode;
  } = {},
) {
  let handle: NixSystemHandle | null = null;
  // nix-wasm#10 option 3 (#66, nix-wasm#60 Phase 2): the /Ctl desktop-control
  // bridge rides AF_VSOCK (virtio-vsock) — the standard host↔guest socket. The
  // guest agent is `pcctl` (`pcctl open calc` / `notify` / `clipget` / `clipset`);
  // the host half is serveCtlVsock below. The bespoke 9P `aname` /Ctl mount it
  // replaced was retired once the guest agent shipped in a republished channel
  // image (mirroring how trans_cb was retired only after virtio-9p booted).
  /** @type {(() => void) | null} teardown for the vsock /Ctl listener */
  let ctlVsockStop: (() => void) | null = null;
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
  let activeMode: LinuxMode | null = null;
  let stateDiskBytes = DEFAULT_STATE_DISK_BYTES;
  // An incomplete first install has no durable boot mirror and will reformat
  // vdb on retry. Keep its seed-copy dirties in the shared image until the
  // mirror appears, then persist one frame instead of an O(n²) append series.
  let stateDiskInstalled = false;
  /** Latest incremental frame that may not have reached durable storage yet. */
  let pendingDiskOverlay: Blob | null = null;
  let autosaveTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();

  // pc (#141): tool-loading activity, so the Linux app can show a tray/toast
  // indicator while a big tool binary (nix.wasm ~16MB, clang.wasm ~57MB) is
  // fetched + compiled on its first exec. ONE slot — loads are effectively
  // serialized (you run a tool, wait, it's cached). `phase` is 'download' (real
  // bytes, from the closure store's lazy blob fetch) then 'preparing' (the opaque
  // stream+compile tail, closed by the host's on_module_cached). null = idle.
  /** @type {{ tool: string, loaded: number, total: number, phase: 'download'|'preparing' } | null} */
  let activity: {
    tool: string;
    loaded: number;
    total: number;
    phase: "download" | "preparing";
  } | null = null;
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
    // The guest mounts the real pc VFS over 9P; the /Ctl desktop-control bridge
    // is a SEPARATE channel over vsock (see the vsock hook below), not a synthetic
    // mount on this VFS anymore. So the engine gets the VFS unwrapped.
    const baseVfs = opts.vfs || vfs;
    // Pre-warm Greenfield so the synchronous wayland bridge (below) has a
    // resolved compositor by the time the guest first speaks Wayland.
    getWaylandCompositor()
      .then((c) => {
        compositorReady = c;
      })
      .catch((e: unknown) => console.error("[linux] Greenfield pre-warm failed", e));
    const attempt = (async () => {
      const mode = opts.mode?.() ?? "mmu";
      const lock = await acquireResourceLock(LINUX_LOCK_NAME);
      if (!lock) {
        throw new Error("Linux is already running in another tab — close it before starting here.");
      }
      stateLock = lock;

      // The selected versioned `linux` image (vmlinux+initramfs+squashfs) is
      // downloaded via the disc installer, verified, and persisted separately;
      // mount it and read the three members out. The compiler toolchain is a
      // separate lazy R2 cache (nixCacheBaseUrl). An incompatible (stale-cached)
      // pc throws EngineTooOldError here instead of crashing mid-boot. (#315)
      const img = await ensureLinuxImage({ mode });

      let state = await loadLinuxState(undefined, mode);
      if (!state) {
        const shortfall = await vfs.storageQuotaShortfall(DEFAULT_STATE_DISK_BYTES);
        if (shortfall)
          throw new Error(`Not enough storage for the Linux system disk (${shortfall}).`);
        state = { installed: false, diskBytes: DEFAULT_STATE_DISK_BYTES };
        await saveLinuxState(state, undefined, mode);
      }
      stateDiskBytes = state.diskBytes;
      stateDiskInstalled = state.installed;
      activeMode = mode;
      const stateImage = await materializeStateDiskImage(state.diskBytes, undefined, mode);

      // A published guest exports the shared compatibility handoff only after
      // activation. Import it once, then use the selected mode's namespaced
      // current pointer; never cross-boot an MMU kernel as NOMMU (or vice versa).
      let vmlinux = img.vmlinux;
      let initramfs = img.initramfs;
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
      // Turn a kernel-worker death during boot into a real, surfaced error. The
      // vendored kernel-host's worker.onerror can only see a detail-less
      // ErrorEvent (blob-URL module worker) — it logs an opaque "[object Event]"
      // and the boot promise would otherwise hang forever. It ALSO forwards the
      // event through onLog as "[worker error] <detail>", so we watch that and
      // reject the boot, which surfaces in the Terminal tab that awaited it.
      let bootDone = false;
      /** @type {(e: Error) => void} */
      let rejectBoot: (e: Error) => void = (): void => {};
      const bootFailed = new Promise<never>((_resolve, reject) => {
        rejectBoot = reject;
      });
      const booted: Promise<NixSystemHandle> = bootNixSystem({
        vmlinux,
        initramfs,
        squashfs: img.squashfs,
        stateDisk: {
          image: stateImage,
          onDirty: () => scheduleDiskAutosave(),
        },
        nixCacheBaseUrl: img.nixCacheBaseUrl ?? undefined,
        vfs: baseVfs,
        onLog: (t) => {
          if (typeof window !== "undefined" && getDevHook("__linuxWlDebug")) {
            console.debug(t);
          }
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
        },
        // nix-wasm#10 option 3: the AF_VSOCK /Ctl bridge — the sole /Ctl transport.
        // Listen on CTL_PORT for the guest agent's (`pcctl`) stream and run the
        // desktop seams (open/clipboard/notify) over it. Wired whenever the app
        // injects its seams; the guest connects via `pcctl` when it wants to drive
        // the desktop.
        vsock: {
          onReady: (device) => {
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
          },
        },
        // nix-wasm#145: the guest's virtio-snd sound card. Attach the
        // AudioWorklet PCM sink (js/linux/guest-audio.js) so guest ALSA sound
        // (libcanberra game events, aplay) plays through the desktop's shared
        // audio context + master gain. Everything downstream is lazy — the
        // AudioContext/worklet only spin up on the first PCM the guest plays.
        snd: {
          onReady: (device) => {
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
      // must not surface as an unhandled rejection (→ global error handler).
      booted.catch(() => {});
      const h = await Promise.race([booted, bootFailed]);
      bootDone = true; // boot settled — later per-task worker errors aren't boot failures
      handle = h;
      // Wayland Phase 4f: wire the SINGLE async server→guest IN sink. EVERY event
      // Greenfield emits — replies, configure, pointer/keyboard, frame callbacks,
      // wl_buffer.release, and server→client fds (the keymap) — goes over the IN
      // vring + IRQ via the boot handle's `pushIn`, which wakes the parked guest.
      const wire = (c: WaylandCompositor) =>
        c.setPushIn((clientId, bytes, fds) => h.pushIn(Number(clientId) >>> 0, bytes, fds));
      if (compositorReady && typeof h.pushIn === "function") {
        wire(compositorReady);
      } else {
        // Compositor may resolve slightly after boot; install when it's ready.
        getWaylandCompositor()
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
          if (!vnet.isEnabled()) await vnet.enable({ persist: false });
          // Optional frame trace at the guest-NIC boundary (off unless
          // localStorage["yore.linux.netDebug"]="1"); see js/linux/net-debug.ts.
          // setLinkUp still targets the real device, so call it on h.net below.
          netPort = vnet.addPort(wrapNetForDebug(h.net), { mac: "52:54:00:cb:00:02" });
          h.net.setLinkUp(vnet.isEnabled());
        } catch (e) {
          console.warn("[linux] vnet attach failed — guest will have no network:", e);
          h.net.setLinkUp(false);
        }
        // Reaching the internet (nix substituting from nix-wasm.cachix.org over
        // its own TCP/IP, nix-wasm#82) is handled by the network stack itself:
        // the first off-LAN name lookup pops a one-time "Connect to the Internet?"
        // consent prompt and brings wan0 up (js/vnet — on-demand dial, shared by
        // every guest). Nothing Linux-specific to do here.
      }
      startDiskAutosave();
      return h;
    })();
    const guarded = attempt.catch(async (error) => {
      stopDiskAutosave();
      activeMode = null;
      stateDiskInstalled = false;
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
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void persistStateDisk();
    }, DISK_AUTOSAVE_DEBOUNCE_MS);
  }

  function startDiskAutosave() {
    stopDiskAutosave();
    if (!handle?.saveDisk) return;
    autosaveTimer = setInterval(() => void persistStateDisk(), DISK_AUTOSAVE_MS);
  }

  function stopDiskAutosave() {
    if (autosaveTimer) clearInterval(autosaveTimer);
    autosaveTimer = null;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  /** Once activation has exported the compatibility handoff, archive it under
   * its memory mode. This makes the next cold boot safe across mode switches. */
  async function recordBootMirrorState() {
    const mode = activeMode;
    if (!mode) return;
    if (!(await archiveGuestBootMirror(mode))) {
      return;
    }
    const mirror = await loadBootMirror(undefined, mode);
    if (!mirror || mirror.manifest?.kernelAbi !== ENGINE_ABI || mirror.manifest.mode !== mode)
      return;
    const current = await loadLinuxState(undefined, mode);
    if (
      current?.installed &&
      current.bootMode === mode &&
      current.generation === mirror.manifest?.generation &&
      current.kernelAbi === ENGINE_ABI &&
      current.systemPath === mirror.manifest?.system
    ) {
      stateDiskInstalled = true;
      return;
    }
    await saveLinuxState(
      {
        installed: true,
        bootMode: mode,
        diskBytes: current?.diskBytes ?? stateDiskBytes,
        generation: mirror.manifest?.generation,
        kernelAbi: ENGINE_ABI,
        systemPath: mirror.manifest?.system,
      },
      undefined,
      mode,
    );
    stateDiskInstalled = true;
  }

  /** Serialize worker snapshots and append each incremental CBHD frame. */
  function persistStateDisk(): Promise<void> {
    flushing = flushing.then(persistStateDiskBody, persistStateDiskBody);
    return flushing;
  }

  function captureStateDiskDelta(): Blob | null {
    if (!stateDiskInstalled) return null;
    const disk = handle?.saveDisk?.() ?? null;
    if (disk) {
      pendingDiskOverlay = pendingDiskOverlay
        ? new Blob([pendingDiskOverlay, disk], { type: "application/octet-stream" })
        : disk;
    }
    return pendingDiskOverlay;
  }

  async function persistStateDiskBody(): Promise<void> {
    const h = handle;
    const mode = activeMode;
    if (!h?.saveDisk || !mode) return;
    try {
      // Activation may have completed since the previous autosave. Record the
      // durable boot mirror first so the same flush captures the seed-copy
      // dirties that produced it; otherwise shutdown can mark the install
      // durable while leaving the state disk empty until a later autosave.
      await recordBootMirrorState();
      const pending = captureStateDiskDelta();
      if (pending) {
        await appendStateDiskOverlay(pending, undefined, mode);
        if (pendingDiskOverlay === pending) pendingDiskOverlay = null;
      }
    } catch (error) {
      console.error("[linux] state disk flush failed", error);
    }
  }

  /** pagehide cannot wait; replay the cached frame, then request one final pack. */
  function flushCachedDiskOnPageHide() {
    const mode = activeMode;
    const pending = captureStateDiskDelta();
    if (pending && mode) void appendStateDiskOverlay(pending, undefined, mode);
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
    else throw new Error(`Linux: all ${userConsoleCount()} terminals are already open`);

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
    ensureWaylandProxy().catch((e) =>
      console.warn("[linux] ensureWaylandProxy failed on console open:", e),
    );

    return session;
  }

  // --- Wayland (Phase 4a): host compositor + launch guest GUI apps ------------
  //
  // Guest Sommelier (`--parent` and `-X`) is inittab (nix-wasm `userspace/init.nix`).
  // Login-shell env is `/etc/profile` + `environment.variables` (system.nix).
  // This function loads Greenfield and reserves the control console for
  // `launchGuestApp`. It must not type env or daemons onto an hvc.
  // `.claude/rules/linux.md`.
  function ensureWaylandProxy() {
    if (wlProxyPromise) return wlProxyPromise;
    wlProxyPromise = (async () => {
      const h = await ensureBooted();
      // Reserve the control console (last index) on first use.
      if (wlConsoleVt < 0) wlConsoleVt = h.consoleCount - 1;
      // Greenfield (~12MB) must be loaded before a client speaks Wayland; the
      // boot pre-warm started it, so await the resolved instance here.
      if (!compositorReady) {
        try {
          compositorReady = await getWaylandCompositor();
        } catch (e) {
          console.error("[linux] Greenfield load failed; Wayland apps unavailable", e);
          throw e;
        }
      }
    })().catch((e) => {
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
    stopDiskAutosave();
    const h = handle;
    if (h && stateDiskInstalled) {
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
    await persistStateDisk();
    // (hangup → kill → onKill deletes the entry; deleting the CURRENT entry
    // during Set iteration is safe per spec)
    for (const s of sessions) s.hangup();
    sessions.clear();
    try {
      ctlVsockStop?.();
    } catch {}
    ctlVsockStop = null;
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
    handle?.kill();
    handle = null;
    bootPromise = null;
    nextConsole = 0;
    freeList.length = 0;
    wlConsoleVt = -1;
    wlProxyPromise = null;
    compositorReady = null;
    activeMode = null;
    stateDiskInstalled = false;
    pendingDiskOverlay = null;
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

  /** Factory reset: wipe the installed disk and boot mirror after shutdown. */
  async function resetLinux(opts: { keepHome?: boolean } = {}) {
    await shutdown();
    await resetLinuxState(opts);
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
      return await rollbackBootGeneration({
        mode: opts.mode?.() ?? "mmu",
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
    launchGuestApp,
  };
}
