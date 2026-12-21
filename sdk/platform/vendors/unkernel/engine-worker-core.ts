import { attachGpu } from "./gpu-bridge.ts";
import { soundSinkOverPort } from "./sound-bridge.ts";
import { portFs } from "./yore-fs.ts";
import { bridgeVsock } from "./vsock-bridge.ts";
import { workerNetDevice, guestMac } from "./net-bridge.ts";
import { openImageCache } from "./image-cache.ts";
import { createDispatcher, failureMessage } from "./dispatch.ts";
import { spawnDetachedApp, watchDetachedApp } from "./detached-app.ts";
import type {
  KernelInstance,
  P9ExportsOption,
  P9RootOption,
  Pty,
  checkSupport as CheckSupportFn,
  createKernel as CreateKernelFn,
  p9PortHandler as P9PortHandlerFn,
} from "../../../../vendor/unkernel/dist/web.mjs";
import {
  ImageUnavailableError,
  UnsupportedJspiError,
  parseCmdline,
  type FromWorker,
  type WorkerRequest,
} from "./protocol.ts";
import { unkernelLog, type UnkernelLog } from "./debug.ts";

const IMAGE_ERROR_THROTTLE_MS = 15_000;
const NINEP_ROOT_MAX_MSIZE = 512 * 1024;
const NINEP_ROOT_REQUEST_TIMEOUT_MS = 120_000;
const NINEP_ROOT_PTY_TIMEOUT_MS = 60_000;
const NINEP_ROOT_READY_TIMEOUT_MS = 900_000;
const BOOT_CONSOLE_MAX_CHARS = 8192;
const BOOT_CONSOLE_ERROR_TAIL_CHARS = 2048;

export interface EngineWorkerDeps {
  send(message: FromWorker, transfer?: Transferable[]): void;
  createKernel?: typeof CreateKernelFn;
  checkSupport?: typeof CheckSupportFn;
  p9PortHandler?: typeof P9PortHandlerFn;
  openImageCache?: typeof openImageCache;
  attachWland?: (
    vm: KernelInstance,
    port: MessagePort,
    opts: undefined,
    log: UnkernelLog,
  ) => Promise<() => void>;
  attachGpu?: typeof attachGpu;
  bridgeVsock?: typeof bridgeVsock;
  portFs?: typeof portFs;
  workerNetDevice?: typeof workerNetDevice;
  soundSinkOverPort?: typeof soundSinkOverPort;
  hasSyncAccessHandle?: () => boolean;
  setGlobalFetch?: (fn: typeof fetch) => void;
  now?: () => number;
  imageErrorThrottleMs?: number;
}

export function createEngineWorker(deps: EngineWorkerDeps) {
  let vm: KernelInstance | undefined;
  let booted = false;
  let bootedWithNinePRoot = false;
  let guestUser: string | undefined;
  let imageCache: Awaited<ReturnType<typeof openImageCache>> | undefined;
  let stopGpu: (() => void) | undefined;
  let stopDisplay: (() => void) | undefined;
  let stopVsock: (() => void) | undefined;
  const stopNinePRootMounts: (() => Promise<void>)[] = [];
  let debug = false;
  let logSync: UnkernelLog = unkernelLog("sync", false);
  let lastImageErrorAt = -Infinity;
  const ptys = new Map<number, Pty>();
  const now = deps.now ?? (() => performance.now());
  const throttleMs = deps.imageErrorThrottleMs ?? IMAGE_ERROR_THROTTLE_MS;

  function send(message: FromWorker, transfer: Transferable[] = []) {
    deps.send(message, transfer);
  }

  function closeAllPtys() {
    for (const pty of ptys.values()) {
      void pty.close().catch(() => {});
    }
    ptys.clear();
  }

  function report(m: WorkerRequest, err: unknown) {
    if ("id" in m) {
      console.warn("[linux] Debian PTY request failed", m.t, m.id, err);
      const pty = ptys.get(m.id);
      ptys.delete(m.id);
      // The page has one terminal per id. Retire the old session as well
      // when a duplicate open invalidates that id.
      if (pty) void pty.close().catch(() => {});
    }
    send(failureMessage(m, err));
  }

  function progress(stage: string, detail?: string) {
    if (debug) console.debug("[linux-unkernel-boot]", stage, detail ?? "");
    send({ t: "progress", stage, detail });
  }

  async function requireJspi() {
    const check =
      deps.checkSupport ?? (await import("../../../../vendor/unkernel/dist/web.mjs")).checkSupport;
    if (!(await check()).jspi) throw new UnsupportedJspiError();
  }

  async function boot(request: Extract<WorkerRequest, { t: "boot" }>) {
    const start = now();
    debug = request.debug;
    logSync = unkernelLog("sync", debug);
    booted = false;
    lastImageErrorAt = -Infinity;
    let bootFetchError: string | undefined;
    let bootConsoleTail = "";
    const bootConsoleDecoder = new TextDecoder();
    const recordBootConsole = (bytes: Uint8Array) => {
      if (booted || bytes.byteLength === 0) return;
      bootConsoleTail += bootConsoleDecoder.decode(bytes, { stream: true });
      if (bootConsoleTail.length > BOOT_CONSOLE_MAX_CHARS) {
        bootConsoleTail = bootConsoleTail.slice(-BOOT_CONSOLE_MAX_CHARS);
      }
    };
    const formatBootConsoleTail = () => {
      const cleaned = bootConsoleTail.replace(/\r/g, "").trim();
      if (!cleaned) return "";
      return cleaned.length > BOOT_CONSOLE_ERROR_TAIL_CHARS
        ? cleaned.slice(-BOOT_CONSOLE_ERROR_TAIL_CHARS)
        : cleaned;
    };
    progress("support");
    const createKernelFn =
      deps.createKernel ?? (await import("../../../../vendor/unkernel/dist/web.mjs")).createKernel;
    await requireJspi();
    guestUser = parseCmdline(request.cmdline).user;
    const ninepRootEnabled = !!request.ninepRoot?.enabled;
    bootedWithNinePRoot = ninepRootEnabled;
    const hasSync = deps.hasSyncAccessHandle ?? (() => "FileSystemSyncAccessHandle" in globalThis);
    const backend = hasSync() ? request.dataDisk.backend : "idb";
    progress(ninepRootEnabled ? "9p-root" : "data-disk", ninepRootEnabled ? "vsock" : backend);
    // The named ports on request are the attachment points for device options
    // here and for services that need the running VM below.
    const openCacheFn = deps.openImageCache ?? openImageCache;
    const setFetch =
      deps.setGlobalFetch ??
      ((fn: typeof fetch) => {
        globalThis.fetch = fn;
      });
    if (request.imageCache) {
      imageCache = await openCacheFn(request.imageUrl, request.imageBytes, request.imageCache, {
        debug,
        onFetchError(err) {
          const detail = err instanceof Error ? err.message : String(err);
          if (!booted) {
            bootFetchError ??= detail;
            return;
          }
          const t = now();
          if (t - lastImageErrorAt < throttleMs) return;
          lastImageErrorAt = t;
          send({
            t: "image-fetch-error",
            message: `Couldn't load part of the Debian system image (${detail}). Reconnect or make Debian available offline in Packages.`,
          });
        },
      });
      setFetch(imageCache.fetch as typeof fetch);
    }
    const netFn = deps.workerNetDevice ?? workerNetDevice;
    const soundFn = deps.soundSinkOverPort ?? soundSinkOverPort;
    let root9p: P9RootOption | undefined;
    let p9Exports: P9ExportsOption | undefined;
    if (ninepRootEnabled && (request.ninepRoot?.rootPort || request.ninepRoot?.nixStorePort)) {
      const p9PortHandlerFn =
        deps.p9PortHandler ??
        (await import("../../../../vendor/unkernel/dist/web.mjs")).p9PortHandler;
      const rootTag = request.ninepRoot.rootTag ?? "linuxroot";
      const nixStoreTag = request.ninepRoot.nixStoreTag ?? "nixstore";
      if (request.ninepRoot.rootPort) {
        const rootHandler = p9PortHandlerFn(request.ninepRoot.rootPort, {
          attachAname: "",
          maxMsize: NINEP_ROOT_MAX_MSIZE,
          requestTimeout: NINEP_ROOT_REQUEST_TIMEOUT_MS,
          closePort: true,
        });
        stopNinePRootMounts.push(async () => {
          await rootHandler.close?.();
        });
        root9p = {
          source: rootHandler,
          aname: rootTag,
          cache: "none",
          readOnly: false,
          requestTimeout: NINEP_ROOT_REQUEST_TIMEOUT_MS,
          appendCmdline: false,
        };
      }
      if (request.ninepRoot.nixStorePort) {
        const nixStoreHandler = p9PortHandlerFn(request.ninepRoot.nixStorePort, {
          attachAname: "",
          maxMsize: NINEP_ROOT_MAX_MSIZE,
          requestTimeout: NINEP_ROOT_REQUEST_TIMEOUT_MS,
          closePort: true,
        });
        stopNinePRootMounts.push(async () => {
          await nixStoreHandler.close?.();
        });
        p9Exports = {
          [nixStoreTag]: {
            source: nixStoreHandler,
            readOnly: true,
            requestTimeout: NINEP_ROOT_REQUEST_TIMEOUT_MS,
          },
        };
      }
    }
    try {
      vm = await createKernelFn({
        worker: false,
        cpus: request.cpus ?? 1,
        jit: true,
        memoryMiB: request.memoryMiB,
        cmdline: request.cmdline,
        distro: {
          kind: "http",
          url: request.imageUrl,
          readOnly: true,
          persist: request.imageCache,
        },
        ...(ninepRootEnabled
          ? {
              ...(root9p ? { root9p } : {}),
              ...(p9Exports ? { p9Exports } : {}),
            }
          : {
              disks: [{ kind: "data", backend, name: request.dataDisk.name, template: "bundled" }],
            }),
        net: request.networkEnabled
          ? netFn(
              request.net,
              Uint8Array.from(guestMac.split(":"), (byte) => parseInt(byte, 16)),
            )
          : undefined,
        vsock: true,
        va: false,
        shm: true,
        sound: soundFn(request.sound, unkernelLog("sound", debug)),
        gl: true,
        gpu: true,
        onProgress(p) {
          progress(p.stage);
        },
        onOutput: recordBootConsole,
      });
    } catch (err) {
      await Promise.allSettled(stopNinePRootMounts.splice(0).map((stop) => stop()));
      if (bootFetchError !== undefined) {
        throw new ImageUnavailableError(
          "Couldn't download Debian image pieces — " + bootFetchError,
        );
      }
      throw err;
    }
    try {
      if (!vm.vsock) throw new Error("Guest vsock unavailable");
      try {
        const attachWlandFn = deps.attachWland ?? (await import("./wland-host.ts")).attachWland;
        stopDisplay = await attachWlandFn(
          vm,
          request.wayland,
          undefined,
          unkernelLog("wayland", debug),
        );
      } catch (error) {
        request.wayland.close();
        progress("display-unavailable", String(error));
        console.warn("[linux] Debian Wayland unavailable", error);
      }
      if (request.glScanout && vm.gl?.gpu) {
        try {
          stopGpu = (deps.attachGpu ?? attachGpu)(vm.gl.gpu, request.gpu);
        } catch (error) {
          console.warn("[linux] Debian GPU unavailable", error);
        }
      }
      stopVsock = (deps.bridgeVsock ?? bridgeVsock)(vm.vsock, request.vsock, [1024, 1025, 1026]);
      if (!ninepRootEnabled) {
        // The SDK prepends the read-only distro at wda. The changes disk is wdb.
        const disk = vm.kernel.block.disks[1];
        if (!disk?.persistent) throw new Error("Changes disk is not persistent");
        traceDiskFlushes(disk, unkernelLog("disk", debug));
      }
      progress("guest-ready-check");
      // First-boot 9P root seeding copies the distro image into YoreFS before
      // kw-init starts kwbox tty serve, which can exceed kwtty's 30s default.
      // Also fail boot loudly if /init fell back to the base initramfs shell
      // (upper=none in /run/kw-base) instead of silently failing pty-open later.
      const readyCmd = ninepRootEnabled
        ? 'if [ -f /run/kw-base ] && grep -q "^upper=none$" /run/kw-base; then cat /run/kw-base >&2; cat /run/kw-overlay.msg >&2 2>/dev/null || true; dmesg 2>/dev/null | tail -n 30 >&2 || true; exit 42; fi; exit 0'
        : "exit 0";
      const result = await vm.exec("sh", ["-c", readyCmd], {
        timeout: ninepRootEnabled ? NINEP_ROOT_READY_TIMEOUT_MS : undefined,
      });
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim();
        const consoleTail = formatBootConsoleTail();
        const parts = [
          detail ? `Guest readiness check failed: ${detail}` : "Guest readiness check failed",
        ];
        if (consoleTail) parts.push(`--- guest boot console ---\n${consoleTail}`);
        throw new Error(parts.join("\n"));
      }
      await vm.mount("/mnt/yore", (deps.portFs ?? portFs)(request.files));
      booted = true;
      bootConsoleTail = "";
      progress("ready");
      send({ t: "booted", ms: now() - start });
    } catch (err) {
      closeAllPtys();
      await Promise.allSettled(stopNinePRootMounts.splice(0).map((stop) => stop()));
      stopGpu?.();
      stopGpu = undefined;
      stopDisplay?.();
      stopDisplay = undefined;
      stopVsock?.();
      stopVsock = undefined;
      await vm.stop();
      vm = undefined;
      booted = false;
      if (bootFetchError !== undefined) {
        throw new ImageUnavailableError(
          "Couldn't download Debian image pieces — " + bootFetchError,
        );
      }
      throw err;
    }
  }

  // `[linux-unkernel-disk]`: each flush the guest asks of the changes disk,
  // with its time. Only wrapped while the trace is on.
  function traceDiskFlushes(disk: { flush?(): unknown }, log: UnkernelLog) {
    const flush = disk.flush?.bind(disk);
    if (!log.enabled || !flush) return;
    let count = 0;
    disk.flush = async () => {
      const start = now();
      const n = ++count;
      try {
        const result: unknown = await flush();
        log("flush", n, "ok", `${String(Math.round(now() - start))}ms`);
        return result;
      } catch (error) {
        log("flush", n, "failed", `${String(Math.round(now() - start))}ms`, error);
        throw error;
      }
    };
  }

  async function syncChanges(reason: string) {
    if (!vm) throw new Error("Engine is not running");
    const start = now();
    const ok = await vm.sync({ timeout: 5000 });
    logSync(reason, ok ? "ok" : "timed out", `${String(Math.round(now() - start))}ms`);
    return ok;
  }

  async function streamPty(id: number, pty: Pty) {
    try {
      const [end] = await Promise.all([
        pty.ended,
        pty.output.pipeTo(
          new WritableStream({
            write(chunk) {
              if (ptys.get(id) !== pty) return;
              const bytes = chunk.slice();
              send({ t: "pty-data", id, bytes }, [bytes.buffer]);
            },
          }),
        ),
      ]);
      if (ptys.get(id) !== pty) return;
      ptys.delete(id);
      send({
        t: "pty-exit",
        id,
        code: end.type === "exit" ? end.code : end.type === "signal" ? 128 + end.signal : -1,
      });
    } catch (err) {
      if (ptys.get(id) === pty) {
        ptys.delete(id);
        console.warn("[linux] Debian PTY stream failed", id, err);
        send({ t: "pty-exit", id, code: -1 });
      }
    } finally {
      if (ptys.get(id) === pty) ptys.delete(id);
    }
  }

  async function handle(m: WorkerRequest) {
    if (m.t === "check-support") {
      await requireJspi();
      send({ t: "supported" });
      return;
    }
    if (m.t === "boot") {
      if (vm) throw new Error("Engine already booted");
      await boot(m);
      return;
    }
    if (m.t === "prefetch-all") {
      const openCacheFn = deps.openImageCache ?? openImageCache;
      const cache = m.image
        ? await openCacheFn(m.image.url, m.image.bytes, m.image.cache)
        : imageCache;
      if (!cache) throw new Error("Missing Debian image");
      await cache.prefetch((loaded, total) => {
        send({ t: "prefetch-progress", loaded, total });
      });
      send({ t: "prefetched" });
      return;
    }
    if (!vm) {
      if (m.t === "pty-input" || m.t === "pty-resize" || m.t === "pty-kill") return;
      throw new Error("Engine is not running");
    }
    switch (m.t) {
      case "pty-open": {
        if (ptys.has(m.id)) throw new Error("PTY already open");
        const pty = await vm.spawn(undefined, [], {
          pty: true,
          cols: m.cols,
          rows: m.rows,
          user: m.user,
          ...(bootedWithNinePRoot ? { timeout: NINEP_ROOT_PTY_TIMEOUT_MS } : {}),
        });
        ptys.set(m.id, pty);
        void streamPty(m.id, pty);
        break;
      }
      case "pty-input":
        await ptys.get(m.id)?.write(m.bytes);
        break;
      case "pty-resize":
        ptys.get(m.id)?.resize(m.cols, m.rows);
        break;
      case "pty-kill": {
        const pty = ptys.get(m.id);
        if (!pty) break;
        ptys.delete(m.id);
        pty.kill();
        void pty.close().catch(() => {});
        break;
      }
      case "exec-detached": {
        const process = await spawnDetachedApp(vm, m.cmd, guestUser);
        send({ t: "launched" });
        void watchDetachedApp(process, m.cmd, send).catch((err: unknown) => {
          if (debug)
            console.debug("[linux-unkernel-boot]", "detached process monitoring failed", err);
        });
        break;
      }
      case "sync":
        if (!(await syncChanges("sync"))) throw new Error("Changes disk sync timed out");
        send({ t: "synced" });
        break;
      case "shutdown":
        try {
          if (!(await syncChanges("shutdown")))
            throw new Error("Changes disk sync timed out during shutdown");
        } finally {
          // Stop even when sync times out. The dispatcher reports the original
          // failure with op:shutdown after the VM has stopped.
          booted = false;
          closeAllPtys();
          await Promise.allSettled(stopNinePRootMounts.splice(0).map((stop) => stop()));
          stopGpu?.();
          stopGpu = undefined;
          stopDisplay?.();
          stopDisplay = undefined;
          stopVsock?.();
          stopVsock = undefined;
          await vm.stop();
          vm = undefined;
        }
        send({ t: "exited" });
        break;
    }
  }

  return createDispatcher(handle, report);
}
