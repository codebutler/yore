import {
  UnsupportedJspiError,
  buildCmdline,
  checkJspiSupported,
  type FromWorker,
} from "../../../platform/vendors/unkernel/protocol.ts";
import { createGuestAudioSink } from "./guest-audio.ts";
import { servePcmOverPort } from "../../../platform/vendors/unkernel/sound-bridge.ts";
import { attachGpuWindow } from "./unkernel-gpu.ts";
import * as files from "../../../system/files.ts";
import { ninePVfs } from "../../../system/files/internal/ninep-vfs.ts";
import { serveFsOverPort } from "../../../platform/vendors/unkernel/yore-fs.ts";
import { linuxBootDir } from "./linux-store.ts";
import { pageVsockDevice } from "../../../platform/vendors/unkernel/vsock-bridge.ts";
import { serveCtlVsock } from "../../emulator/internal/guest-ctl/vsock.ts";
import { serveGuestFs } from "./guest-fs.ts";
import { serveGuestTray } from "./guest-tray.ts";
import { openReadSource } from "../../../system/files/internal/open-read-source.ts";
import { mount } from "../../../system/files/internal/mount-table.ts";
import { unmount } from "../../../system/files.ts";
import { pageNetStreams, guestMac } from "../../../platform/vendors/unkernel/net-bridge.ts";
import { on } from "../../../system/bus.ts";
import * as vnet from "../../../system/vnet.ts";
import type { CtlSeams } from "../../../system/vnet/internal/guest-ctl/protocol.ts";
import type { LinuxBootProgress } from "../../linux.ts";
import { startEngine, type EngineClient } from "../../../platform/vendors/unkernel/client.ts";
import {
  DEBIAN_DATA_DISK_NAME,
  deleteDebianChanges,
  pruneDebianImagePieces,
} from "../../../platform/vendors/unkernel/image-cache.ts";
import {
  readLocalStorage,
  writeLocalStorage,
  removeLocalStorage,
} from "../../../platform/storage.ts";
import { requestPersistence } from "../../../system/storage.ts";
import { acquireResourceLock } from "../../../system/locks.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { computerName } from "../../../system/sharing.ts";
import { notify } from "../../../system/notify.ts";
import {
  DebianImageUnavailableError,
  resolveDebianImage,
  bootVersionKey,
  offlineVersionKey,
  pendingResetKey,
} from "../../../system/packages/internal/linux-debian-channel.ts";
import type { LinuxKernelService, LinuxActivity } from "./service.ts";
import { unixUserName, unixHostName } from "./guest-identity.ts";
import type { UnkernelWayland } from "./unkernel-wayland.ts";
import { guestCpuCount, guestMemoryMiB } from "./guest-memory.ts";
import { deviceMemory, hardwareConcurrency } from "../../../platform/system-info.ts";
import { isTouch } from "../../../system/environment.ts";
import { unkernelLog } from "../../../platform/vendors/unkernel/debug.ts";
import {
  engineRootAname,
  engineRootHostPath,
  isNinePRootEnabled,
  resetLinuxNinePRoot,
  type LinuxNinePResetVfs,
} from "./ninep-boot-plan.ts";
import { purgeNinePRootSubtree } from "./ninep-root-profile.ts";
import { startNinePRootSession, type NinePRootSession } from "./ninep-root-session.ts";
import { LinuxStoppedError, unlessStopped } from "./stopped.ts";

export interface UnkernelNinePRootOptions {
  readonly enabled: boolean;
  readonly nixCacheBaseUrl?: string;
  readonly trustedPublicKeys?: readonly string[];
  readonly perArchStore?: boolean;
  readonly rootMountPoint?: string;
  readonly nixStoreMountPoint?: string;
  readonly startSession?: typeof startNinePRootSession;
  readonly resetVfs?: LinuxNinePResetVfs;
}

const guestServices = { serveCtlVsock, serveGuestFs, serveGuestTray };

type Stop = () => void | Promise<void>;
/** The page-side devices a booting guest is attached to, before boot. */
export interface DebianAttaches {
  gpu(port: MessagePort): Stop;
  sound(port: MessagePort): Stop;
  /** Loads the Wayland host on first use, so it stays out of the boot path. */
  wayland(port: MessagePort): Promise<UnkernelWayland>;
  files(port: MessagePort): Stop;
}
const defaultAttaches: DebianAttaches = {
  gpu: (port) => attachGpuWindow(port),
  sound(port) {
    const audio = createGuestAudioSink();
    const close = servePcmOverPort(port, audio.sink);
    return () => {
      close();
      audio.stop();
    };
  },
  async wayland(port) {
    const { attachUnkernelWayland } = await import("./unkernel-wayland.ts");
    return attachUnkernelWayland(port);
  },
  files: (port) =>
    serveFsOverPort(
      ninePVfs({ ...files, openReadSource }, (text) => {
        notify(text, { title: "Linux", timeout: 8000 });
      }),
      port,
      ["/Linux", linuxBootDir()],
      files.isWritablePath,
    ),
};
const defaults = {
  identity: async () => ({
    screenName: (await publicIdentity()).screenName,
    host: await computerName(),
  }),
  lock: (): Promise<{ release(): Promise<void> } | null> =>
    acquireResourceLock("yore.linux.debian"),
  persist: requestPersistence,
  version: () => readLocalStorage(bootVersionKey),
  record: (version: string) => {
    writeLocalStorage(bootVersionKey, version);
  },
  erase: deleteDebianChanges,
  prune: async (version: string) => {
    const lock = await acquireResourceLock("yore.linux.debian.download", { ifAvailable: false });
    if (!lock) throw new Error("Debian image cache is busy");
    try {
      await pruneDebianImagePieces(version);
      if (readLocalStorage(offlineVersionKey) !== version) removeLocalStorage(offlineVersionKey);
    } finally {
      await lock.release();
    }
  },
  notify: (message: string) => {
    notify(message, { title: "Linux" });
  },
  pendingReset: () => readLocalStorage(pendingResetKey) === "1",
  setPendingReset: (pending: boolean) => {
    if (pending) writeLocalStorage(pendingResetKey, "1");
    else removeLocalStorage(pendingResetKey);
  },
  checkSupport: async () => {
    if (!(await checkJspiSupported())) throw new UnsupportedJspiError();
  },
};
export function createUnkernelService(
  opts: {
    startEngine?: typeof startEngine;
    resolveImage?: typeof resolveDebianImage;
    onBootProgress?: (p: LinuxBootProgress) => void;
    ctl?: CtlSeams;
    services?: typeof guestServices;
    deps?: Partial<typeof defaults>;
    network?: Pick<typeof vnet, "isEnabled" | "enable" | "addPort" | "loadEnabledPref"> & {
      /** The virtual network turned on or off. */
      onStateChange?: (fn: () => void) => () => void;
    };
    attach?: DebianAttaches;
    /** Guest RAM in MiB; sized by device when absent. */
    memoryMiB?: () => number;
    /** Guest vCPU count; sized by device when absent. */
    cpus?: () => number;
    shutdownTimeoutMs?: number;
    /** 9P2000.L guest root over `appDataFolder("linux")` (#2562).
     *  Enabled by default; pass `false` or set `localStorage["yore.linux.ninepRoot"] = "0"`
     *  to fall back to the legacy EROFS + changes-disk path. */
    ninepRoot?: boolean | UnkernelNinePRootOptions;
  } = {},
): LinuxKernelService {
  const network = opts.network ?? vnet;
  const onNetworkChange =
    opts.network?.onStateChange ?? ((fn: () => void) => on(vnet.TOPIC_VNET_STATE, fn));
  const attach = opts.attach ?? defaultAttaches;
  const memoryMiB =
    opts.memoryMiB ?? (() => guestMemoryMiB({ deviceMemoryGiB: deviceMemory(), touch: isTouch() }));
  const cpus =
    opts.cpus ??
    (() =>
      guestCpuCount({
        hardwareConcurrency: hardwareConcurrency(),
        deviceMemoryGiB: deviceMemory(),
        touch: isTouch(),
      }));
  const services = opts.services ?? guestServices;
  const stopServices: (() => void | Promise<void>)[] = [];
  let detachNetwork: (() => void) | undefined;
  function resolveNinePRoot(): UnkernelNinePRootOptions {
    if (typeof opts.ninepRoot === "boolean") return { enabled: opts.ninepRoot };
    if (opts.ninepRoot) return opts.ninepRoot;
    return { enabled: isNinePRootEnabled() };
  }
  const deps = {
    identity: () => (opts.deps?.identity ?? defaults.identity)(),
    lock: () => (opts.deps?.lock ?? defaults.lock)(),
    persist: () => (opts.deps?.persist ?? defaults.persist)(),
    version: () => (opts.deps?.version ?? defaults.version)(),
    record: (v: string) => {
      (opts.deps?.record ?? defaults.record)(v);
    },
    erase: () => (opts.deps?.erase ?? defaults.erase)(),
    prune: (v: string) => (opts.deps?.prune ?? defaults.prune)(v),
    notify: (m: string) => {
      (opts.deps?.notify ?? defaults.notify)(m);
    },
    pendingReset: () => (opts.deps?.pendingReset ?? defaults.pendingReset)(),
    setPendingReset: (p: boolean) => {
      (opts.deps?.setPendingReset ?? defaults.setPendingReset)(p);
    },
    checkSupport: () => (opts.deps?.checkSupport ?? defaults.checkSupport)(),
  };
  let lock: Awaited<ReturnType<typeof defaults.lock>> = null;
  let client: EngineClient | undefined,
    ready = false,
    user = "",
    nextId = 0;
  let starting = false;
  /** Resets asked for that are not through. */
  let resets = 0;
  let bootPromise: Promise<void> | undefined;
  /** Ended by a shutdown, for every start asked for before it. */
  let life = new AbortController();
  let queue = Promise.resolve();
  let notifiedVersionChange: string | null = null;
  interface SessionState {
    listeners: Set<(bytes: Uint8Array) => void>;
    buffer: Uint8Array[];
    exited: boolean;
  }
  const sessions = new Map<number, SessionState>();
  const activity = new Set<(a: LinuxActivity) => void>();
  let reply: ((m: FromWorker) => void) | undefined;
  function queued(fn: () => Promise<void>) {
    const work = queue.then(fn);
    queue = work.catch(() => {});
    return work;
  }
  let crashCleanup = Promise.resolve();
  async function acquire() {
    await crashCleanup;
    lock ??= await deps.lock();
    if (!lock) throw new Error("Linux is open in another tab");
  }
  async function release() {
    const held = lock;
    lock = null;
    await held?.release();
  }
  function dispose() {
    const drains = stopServices
      .splice(0)
      .reverse()
      .map((stopService) => Promise.resolve(stopService()));
    detachNetwork?.();
    detachNetwork = undefined;
    client?.terminate();
    client = undefined;
    ready = false;
    reply = undefined;
    const message = new TextEncoder().encode("\r\n[Linux has shut down]\r\n");
    for (const session of sessions.values()) for (const cb of session.listeners) cb(message);
    sessions.clear();
    return Promise.all(drains);
  }
  function deliverPty(id: number, bytes: Uint8Array, exiting: boolean) {
    const session = sessions.get(id);
    if (!session) return;
    if (session.listeners.size > 0) {
      for (const cb of session.listeners) cb(bytes);
      if (exiting) sessions.delete(id);
    } else {
      session.buffer.push(bytes);
      if (exiting) session.exited = true;
    }
  }
  function receive(m: FromWorker) {
    reply?.(m);
    if (m.t === "exec-exit") {
      const detail = m.stderrTail.trim();
      (opts.ctl?.notify ?? deps.notify)(
        `Couldn’t open “${m.cmd}” (exit status ${String(m.code)})${detail ? ": " + detail : ""}`,
      );
    }
    if (m.t === "image-fetch-error") {
      (opts.ctl?.notify ?? deps.notify)(m.message);
    }
    if (m.t === "pty-data") {
      deliverPty(m.id, m.bytes, false);
    }
    if (m.t === "pty-exit") {
      const message = new TextEncoder().encode(
        m.code === -1
          ? "\r\n[Linux could not open or continue this shell]\r\n"
          : `\r\n[Linux shell exited with status ${String(m.code)}]\r\n`,
      );
      deliverPty(m.id, message, true);
    }
    if (m.t === "progress") {
      opts.onBootProgress?.({ stage: "starting", installed: true, mode: "debian" });
      for (const cb of activity) cb({ tool: "Debian", phase: "preparing", loaded: 0, total: 0 });
    }
    if (m.t === "error" && !m.op && ready) {
      const draining = dispose();
      const held = lock;
      lock = null;
      crashCleanup = draining.then(async () => {
        await held?.release();
      });
    }
  }
  function exchange(
    send: () => void,
    success: "supported" | "booted" | "exited" | "launched",
    op: "check-support" | "boot" | "shutdown" | "exec-detached",
  ) {
    return new Promise<void>((resolve, reject) => {
      reply = (m) => {
        if (m.t === success) {
          reply = undefined;
          resolve();
        }
        if (m.t === "error" && (!m.op || m.op === op)) {
          reply = undefined;
          reject(
            m.code === "unsupported-jspi"
              ? new UnsupportedJspiError()
              : m.code === "image-unavailable"
                ? new DebianImageUnavailableError("unreachable", m.message)
                : new Error(m.message),
          );
        }
      };
      send();
    });
  }
  async function boot(stopped: AbortSignal) {
    if (ready) return;
    stopped.throwIfAborted();
    starting = true;
    try {
      opts.onBootProgress?.({ stage: "preparing", mode: "debian" });
      await acquire();
      await unlessStopped(stopped, () => deps.persist());
      const image = await unlessStopped(stopped, () => (opts.resolveImage ?? resolveDebianImage)());
      const identity = await deps.identity();
      user = unixUserName(identity.screenName ?? "");
      const version = deps.version();
      let resetSystem = deps.pendingReset();
      if (version && version !== image.version) {
        resetSystem = true;
        if (notifiedVersionChange !== image.version) {
          notifiedVersionChange = image.version;
          (opts.ctl?.notify ?? deps.notify)(
            "Debian was updated. Installed packages are reset; your home folder stays.",
          );
        }
      }
      try {
        if (!network.isEnabled() && network.loadEnabledPref())
          await unlessStopped(stopped, () => network.enable({ persist: false }));
      } catch (error) {
        stopped.throwIfAborted();
        console.warn("[linux] Could not enable vnet for Debian", error);
      }
      stopped.throwIfAborted();
      const engine = (opts.startEngine ?? startEngine)();
      client = engine;
      engine.on(receive);
      // `[linux-unkernel-net]`: the NIC and its link.
      const logNet = unkernelLog("net");
      try {
        if (network.isEnabled()) {
          const streams = pageNetStreams(engine.ports.net);
          const nic = network.addPort(streams, { mac: guestMac });
          logNet("NIC attached", guestMac);
          let link: boolean | undefined;
          const followLink = () => {
            const up = network.isEnabled();
            if (up !== link) logNet("link", up ? "up" : "down");
            link = up;
            streams.setLinkUp(up);
          };
          const off = onNetworkChange(followLink);
          detachNetwork = () => {
            off();
            nic.detach();
            logNet("NIC detached");
          };
          followLink();
        } else {
          // Off at boot means the guest has no network device. Turning the
          // network on later cannot add one, so say what will.
          logNet("no NIC: the virtual network is off");
          let told = false;
          const off = onNetworkChange(() => {
            if (told || !network.isEnabled()) return;
            told = true;
            logNet("network turned on with no NIC; asking for a restart");
            (opts.ctl?.notify ?? deps.notify)("Restart Linux to connect it to the network.");
          });
          stopServices.push(off);
        }
      } catch (error) {
        console.warn("[linux] Debian vnet attach failed", error);
      }
      const glScanout = readLocalStorage("yore.linux.glScanout") === "1";
      if (glScanout) startService("GPU", () => attach.gpu(engine.ports.gpu));
      startService("sound", () => attach.sound(engine.ports.sound));
      let wayland: UnkernelWayland | undefined;
      let attaching: Promise<UnkernelWayland> | undefined;
      try {
        const attached = attach.wayland(engine.ports.wayland);
        attaching = attached;
        wayland = await unlessStopped(stopped, () => attached);
        const stopWayland = wayland;
        stopServices.push(() => {
          stopWayland();
        });
      } catch (error) {
        if (stopped.aborted) {
          attaching?.then(
            (late) => {
              late();
            },
            () => {},
          );
          throw error;
        }
        console.warn("[linux] Debian Wayland service failed", error);
      }
      startService("/mnt/yore", () => attach.files(engine.ports.files));
      const ninepRootCfg = resolveNinePRoot();
      let ninepRootSession: NinePRootSession | undefined;
      if (ninepRootCfg.enabled) {
        const resetVfs = ninepRootCfg.resetVfs ?? files;
        const debianRoot = engineRootHostPath("debian");
        // If an earlier cold seed was interrupted before /kw/layer finished
        // copying onto the root (after /kw/distro/usr and /var), /bin/sh may
        // already exist and make /init skip seeding. Check /etc/init.d/yore-guest
        // (from /kw/layer, copied last) and clear partial system files if missing.
        let incompleteSeed = false;
        if (!resetSystem) {
          const rootExists = await resetVfs.stat(debianRoot).catch(() => null);
          if (rootExists) {
            const entries = await resetVfs.list(debianRoot).catch(() => []);
            const hasSystemEntries = entries.some((e) => (e.name ?? "") !== "home");
            if (hasSystemEntries) {
              const yoreGuest = await resetVfs
                .stat(`${debianRoot}/etc/init.d/yore-guest`)
                .catch(() => null);
              incompleteSeed = !yoreGuest;
            }
          }
        }
        if (resetSystem || incompleteSeed) {
          // On Debian image updates, deferred system resets, or interrupted
          // cold seeds, clear system entries inside the Debian 9P root while
          // preserving `home/` so `/init` re-seeds cleanly from the distro image.
          await resetLinuxNinePRoot(resetVfs, {
            rootPath: debianRoot,
            deleteHome: false,
          });
          if (!ninepRootCfg.resetVfs) {
            await purgeNinePRootSubtree({
              subPath: engineRootAname("debian"),
              deleteRoot: false,
              preserveNames: ["home"],
            });
          }
        }
        const startSession = ninepRootCfg.startSession ?? startNinePRootSession;
        ninepRootSession = await startSession({
          engine: "debian",
          nixCacheBaseUrl: ninepRootCfg.nixCacheBaseUrl,
          trustedPublicKeys: ninepRootCfg.trustedPublicKeys,
          perArchStore: ninepRootCfg.perArchStore,
        });
        const activeSession = ninepRootSession;
        stopServices.push(() => activeSession.dispose());
      }
      stopped.throwIfAborted();
      const bootCmdline = ninepRootSession
        ? ninepRootSession.buildCmdline({
            user,
            host: unixHostName(identity.host),
            reset: resetSystem ? "system" : undefined,
          })
        : buildCmdline({
            user,
            host: unixHostName(identity.host),
            reset: resetSystem ? "system" : undefined,
          });
      await unlessStopped(stopped, () =>
        exchange(
          () => {
            engine.post({
              t: "boot",
              glScanout,
              imageUrl: image.url,
              imageBytes: image.bytes,
              imageSha256: image.sha256,
              imageCache: "linux-debian-" + image.version,
              dataDisk: { name: DEBIAN_DATA_DISK_NAME, backend: "opfs" },
              cmdline: bootCmdline,
              memoryMiB: memoryMiB(),
              cpus: cpus(),
              networkEnabled: !!detachNetwork,
              ...(ninepRootSession
                ? {
                    ninepRoot: {
                      enabled: true,
                      arch: ninepRootSession.plan.arch,
                      nixStoreAname: ninepRootSession.plan.nixStore.aname,
                      rootTag: ninepRootSession.plan.root.tag,
                      nixStoreTag: ninepRootSession.plan.nixStore.tag,
                      rootMountPoint: ninepRootCfg.rootMountPoint,
                      nixStoreMountPoint: ninepRootCfg.nixStoreMountPoint,
                      rootPort: ninepRootSession.rootChannel.port,
                      nixStorePort: ninepRootSession.nixStoreChannel.port,
                    },
                  }
                : {}),
            });
          },
          "booted",
          "boot",
        ),
      );
      stopped.throwIfAborted();
      const device = pageVsockDevice(engine.ports.vsock);
      stopServices.push(() => {
        device.dispose();
      });
      function startService(name: string, start: () => Stop) {
        try {
          stopServices.push(start());
        } catch (error) {
          console.warn("[linux] Debian " + name + " service failed", error);
        }
      }
      const ctl = opts.ctl;
      if (ctl) startService("/Ctl", () => services.serveCtlVsock(device, ctl));
      startService("/Linux", () => services.serveGuestFs(device, { vfs: { mount, unmount } }));
      // An X11 tray icon's menu is a rootless toplevel with no position:
      // the right-click tells the Wayland host where the next one goes.
      startService("guest tray", () =>
        services.serveGuestTray(device, undefined, undefined, undefined, (x, y) => {
          wayland?.expectTrayPopup(x, y);
        }),
      );
      for (const cb of activity) cb(null);
      deps.record(image.version);
      deps.setPendingReset(false);
      notifiedVersionChange = null;
      ready = true;
      opts.onBootProgress?.({ stage: "ready", mode: "debian" });
      // An older image's pieces go once the new one has booted. The prune
      // waits for the offline-download lock, so it never holds up boot: a
      // first boot (no version recorded) has nothing to prune at all.
      if (version && version !== image.version) {
        deps.prune(image.version).catch((err: unknown) => {
          console.warn("[linux] Could not prune older Debian image pieces", err);
        });
      }
    } catch (err) {
      await dispose();
      for (const cb of activity) cb(null);
      // The shutdown that ended it comes next: it gives up the lock and says so.
      if (stopped.aborted) throw new LinuxStoppedError();
      await release();
      const fallbackOffered =
        err instanceof UnsupportedJspiError || err instanceof DebianImageUnavailableError;
      opts.onBootProgress?.({
        stage: "error",
        mode: "debian",
        message: String(err),
        ...(fallbackOffered ? { fallbackOffered: true } : {}),
      });
      throw err;
    } finally {
      starting = false;
    }
  }
  function ensureBooted() {
    if (bootPromise) return bootPromise;
    const { signal: stopped } = life;
    const pending = queued(() => boot(stopped)).finally(() => {
      if (bootPromise === pending) bootPromise = undefined;
    });
    bootPromise = pending;
    return pending;
  }
  async function stop() {
    const engine = client;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!engine) {
        await crashCleanup;
        return;
      }
      // The worker normally completes its five-second sync and stops itself.
      // A hung worker may never dispatch the request or return an error.
      await Promise.race([
        exchange(
          () => {
            engine.post({ t: "shutdown" });
          },
          "exited",
          "shutdown",
        ),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => {
            reject(new Error("Debian worker shutdown timed out"));
          }, opts.shutdownTimeoutMs ?? 8000);
        }),
      ]);
    } catch (err) {
      console.warn("[linux] Forcing Debian worker shutdown", {
        op: "shutdown",
        message: String(err),
      });
    } finally {
      clearTimeout(deadline);
      await dispose();
    }
  }
  return {
    ensureBooted,
    isBooted: () => ready,
    isStarting: () => starting || (!!bootPromise && !ready),
    hasFreeConsole: () => true,
    async openConsole(cols = 80, rows = 24) {
      await ensureBooted();
      const engine = client;
      if (!engine) throw new Error("Linux stopped");
      const id = ++nextId;
      const session: SessionState = {
        listeners: new Set<(b: Uint8Array) => void>(),
        buffer: [],
        exited: false,
      };
      sessions.set(id, session);
      engine.post({ t: "pty-open", id, cols, rows, user });
      return {
        write(b) {
          if (sessions.has(id) && !session.exited)
            engine.post({
              t: "pty-input",
              id,
              bytes: typeof b === "string" ? new TextEncoder().encode(b) : b,
            });
        },
        resize(cols, rows) {
          if (sessions.has(id) && !session.exited) engine.post({ t: "pty-resize", id, cols, rows });
        },
        onData(cb) {
          session.listeners.add(cb);
          if (session.buffer.length > 0) {
            for (const chunk of session.buffer.splice(0)) cb(chunk);
            if (session.exited) sessions.delete(id);
          }
          return () => session.listeners.delete(cb);
        },
        kill() {
          if (sessions.delete(id) && !session.exited) engine.post({ t: "pty-kill", id });
        },
      };
    },
    applicationsDir: () => "/Linux/usr/share/applications",
    launchGuestApp(cmd) {
      const { signal: stopped } = life;
      return queued(async () => {
        await boot(stopped);
        const engine = client;
        if (!engine) throw new Error("Linux stopped");
        await exchange(
          () => {
            engine.post({ t: "exec-detached", cmd });
          },
          "launched",
          "exec-detached",
        );
      });
    },
    shutdown({ releaseLock = true } = {}) {
      // (A reset starts Linux again.)
      const wasUp = ready || starting || !!bootPromise || resets > 0;
      life.abort(new LinuxStoppedError());
      life = new AbortController();
      bootPromise = undefined;
      return queued(async () => {
        try {
          await stop();
        } finally {
          if (wasUp) opts.onBootProgress?.({ stage: "stopped", mode: "debian" });
          if (releaseLock) await release();
        }
      });
    },
    reset({ deleteHome }) {
      const { signal: stopped } = life;
      bootPromise = undefined;
      resets++;
      return queued(async () => {
        await acquire();
        try {
          const ninepRootCfg = resolveNinePRoot();
          if (!ready) await deps.checkSupport();
          if (!ninepRootCfg.enabled && !deleteHome) deps.setPendingReset(true);
          await stop();
          if (ninepRootCfg.enabled) {
            // Resetting a 9P-rooted Debian guest deletes `appDataFolder("linux")/debian`
            // (or everything inside it except `home/` when preserving home), leaving
            // sibling engine roots untouched.
            await resetLinuxNinePRoot(ninepRootCfg.resetVfs ?? files, {
              rootPath: engineRootHostPath("debian"),
              deleteHome,
            });
            if (!ninepRootCfg.resetVfs) {
              await purgeNinePRootSubtree({
                subPath: engineRootAname("debian"),
                deleteRoot: deleteHome,
                preserveNames: deleteHome ? [] : ["home"],
              });
            }
            deps.setPendingReset(false);
          } else if (deleteHome) {
            await deps.erase();
            deps.setPendingReset(false);
          }
          // A stop ends only the start: the reset is done, or the next start does it.
          await boot(stopped).catch((error: unknown) => {
            if (!stopped.aborted) throw error;
          });
        } catch (error) {
          await release();
          throw error;
        }
      }).finally(() => {
        resets--;
      });
    },
    flushCachedDiskOnPageHide() {
      if (ready) client?.post({ t: "sync" });
    },
    onActivity(cb) {
      activity.add(cb);
      cb(null);
      return () => activity.delete(cb);
    },
  };
}
