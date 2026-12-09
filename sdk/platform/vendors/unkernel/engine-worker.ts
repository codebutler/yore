import { attachGpu } from "./gpu-bridge.ts";
import { soundSinkOverPort } from "./sound-bridge.ts";
import { portFs } from "./yore-fs.ts";
import { bridgeVsock } from "./vsock-bridge.ts";
import { workerNetDevice, guestMac } from "./net-bridge.ts";
import { openImageCache } from "./image-cache.ts";
import { createDispatcher, failureMessage } from "./dispatch.ts";
import { spawnDetachedApp, watchDetachedApp } from "./detached-app.ts";
import type { KernelInstance, Pty } from "../../../../vendor/unkernel/dist/web.mjs";
import { UnsupportedJspiError, type FromWorker, type WorkerRequest } from "./protocol.ts";
import { unkernelLog, type UnkernelLog } from "./debug.ts";

let vm: KernelInstance | undefined;
let guestUser: string | undefined;
let imageCache: Awaited<ReturnType<typeof openImageCache>> | undefined;
let stopGpu: (() => void) | undefined;
let stopDisplay: (() => void) | undefined;
let stopVsock: (() => void) | undefined;
let debug = false;
let logSync: UnkernelLog = unkernelLog("sync", false);
const ptys = new Map<number, Pty>();

function send(message: FromWorker, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

function report(m: WorkerRequest, err: unknown) {
  if ("id" in m) {
    if (debug) console.debug("[linux-unkernel-boot]", m.t, m.id, err);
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

async function boot(request: Extract<WorkerRequest, { t: "boot" }>) {
  const start = performance.now();
  debug = request.debug;
  logSync = unkernelLog("sync", debug);
  progress("support");
  const { createKernel } = await import("../../../../vendor/unkernel/dist/web.mjs");
  await requireJspi();
  guestUser = /(?:^| )yore\.user=([^ ]+)/.exec(request.cmdline)?.[1];
  const backend = "FileSystemSyncAccessHandle" in self ? request.dataDisk.backend : "idb";
  progress("data-disk", backend);
  // The named ports on request are the attachment points for device options
  // here and for services that need the running VM below.
  if (request.imageCache) {
    imageCache = await openImageCache(request.imageUrl, request.imageBytes, request.imageCache, {
      debug,
    });
    globalThis.fetch = imageCache.fetch;
  }
  vm = await createKernel({
    worker: false,
    cpus: request.cpus ?? 1,
    jit: true,
    memoryMiB: request.memoryMiB,
    cmdline: request.cmdline,
    distro: { kind: "http", url: request.imageUrl, readOnly: true, persist: request.imageCache },
    disks: [{ kind: "data", backend, name: request.dataDisk.name, template: "bundled" }],
    net: request.networkEnabled
      ? workerNetDevice(
          request.net,
          Uint8Array.from(guestMac.split(":"), (byte) => parseInt(byte, 16)),
        )
      : undefined,
    vsock: true,
    va: false,
    shm: true,
    sound: soundSinkOverPort(request.sound, unkernelLog("sound", debug)),
    gl: true,
    gpu: true,
    onProgress(p) {
      progress(p.stage);
    },
  });
  try {
    if (!vm.vsock) throw new Error("Guest vsock unavailable");
    try {
      const { attachWland } = await import("./wland-host.ts");
      stopDisplay = await attachWland(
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
        stopGpu = attachGpu(vm.gl.gpu, request.gpu);
      } catch (error) {
        console.warn("[linux] Debian GPU unavailable", error);
      }
    }
    stopVsock = bridgeVsock(vm.vsock, request.vsock, [1024, 1025, 1026]);
    // The SDK prepends the read-only distro at wda. The changes disk is wdb.
    const disk = vm.kernel.block.disks[1];
    if (!disk?.persistent) throw new Error("Changes disk is not persistent");
    traceDiskFlushes(disk, unkernelLog("disk", debug));
    progress("guest-ready-check");
    const result = await vm.exec("sh", ["-c", "exit 0"]);
    if (result.exitCode !== 0) throw new Error("Guest readiness check failed");
    await vm.mount("/mnt/yore", portFs(request.files));
    progress("ready");
    send({ t: "booted", ms: performance.now() - start });
  } catch (err) {
    stopGpu?.();
    stopGpu = undefined;
    stopDisplay?.();
    stopDisplay = undefined;
    stopVsock?.();
    stopVsock = undefined;
    await vm.stop();
    vm = undefined;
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
    const start = performance.now();
    const n = ++count;
    try {
      const result: unknown = await flush();
      log("flush", n, "ok", `${String(Math.round(performance.now() - start))}ms`);
      return result;
    } catch (error) {
      log("flush", n, "failed", `${String(Math.round(performance.now() - start))}ms`, error);
      throw error;
    }
  };
}

async function syncChanges(reason: string) {
  if (!vm) throw new Error("Engine is not running");
  const start = performance.now();
  const ok = await vm.sync({ timeout: 5000 });
  logSync(reason, ok ? "ok" : "timed out", `${String(Math.round(performance.now() - start))}ms`);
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
    send({
      t: "pty-exit",
      id,
      code: end.type === "exit" ? end.code : end.type === "signal" ? 128 + end.signal : -1,
    });
  } catch (err) {
    if (ptys.get(id) === pty) {
      if (debug) console.debug("[linux-unkernel-boot]", "pty-output", id, err);
      send({ t: "pty-exit", id, code: -1 });
    }
  } finally {
    if (ptys.get(id) === pty) ptys.delete(id);
  }
}

async function requireJspi() {
  const { checkSupport } = await import("../../../../vendor/unkernel/dist/web.mjs");
  if (!(await checkSupport()).jspi) throw new UnsupportedJspiError();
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
    const cache = m.image
      ? await openImageCache(m.image.url, m.image.bytes, m.image.cache)
      : imageCache;
    if (!cache) throw new Error("Missing Debian image");
    await cache.prefetch((loaded, total) => {
      send({ t: "prefetch-progress", loaded, total });
    });
    send({ t: "prefetched" });
    return;
  }
  if (!vm) throw new Error("Engine is not running");
  switch (m.t) {
    case "pty-open": {
      if (ptys.has(m.id)) throw new Error("PTY already open");
      const pty = await vm.spawn(undefined, [], {
        pty: true,
        cols: m.cols,
        rows: m.rows,
        user: m.user,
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
    case "pty-kill":
      ptys.get(m.id)?.kill();
      break;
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

const dispatch = createDispatcher(handle, report);
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void dispatch(event.data);
};
