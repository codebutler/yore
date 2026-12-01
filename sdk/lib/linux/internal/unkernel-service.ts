import type { CtlSeams } from "../../emulator/internal/guest-ctl/protocol.ts";
import type { LinuxBootProgress } from "../../linux.ts";
import { startEngine, type EngineClient } from "../../../platform/vendors/unkernel/client.ts";
import { buildCmdline, type FromWorker } from "../../../platform/vendors/unkernel/protocol.ts";
import { deleteDebianChanges } from "../../../platform/vendors/unkernel/image-cache.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { requestPersistence } from "../../../system/storage.ts";
import { acquireResourceLock } from "../../../system/locks.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { computerName } from "../../../system/sharing.ts";
import { notify } from "../../../system/notify.ts";
import {
  resolveDebianImage,
  bootVersionKey,
} from "../../../system/packages/internal/linux-debian-channel.ts";
import type { LinuxKernelService, LinuxActivity } from "./service.ts";
import { unixUserName, unixHostName } from "./guest-identity.ts";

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
  notify: (message: string) => {
    notify(message, { title: "Linux" });
  },
};
export function createUnkernelService(
  opts: {
    startEngine?: typeof startEngine;
    resolveImage?: typeof resolveDebianImage;
    onBootProgress?: (p: LinuxBootProgress) => void;
    ctl?: CtlSeams;
    deps?: typeof defaults;
  } = {},
): LinuxKernelService {
  const deps = opts.deps ?? defaults;
  let lock: Awaited<ReturnType<typeof defaults.lock>> = null;
  let client: EngineClient | undefined,
    ready = false,
    user = "",
    nextId = 0;
  let starting = false;
  let bootPromise: Promise<void> | undefined;
  let queue = Promise.resolve();
  let needsReset = false;
  const sessions = new Map<number, Set<(bytes: Uint8Array) => void>>();
  const activity = new Set<(a: LinuxActivity) => void>();
  let reply: ((m: FromWorker) => void) | undefined;
  function queued(fn: () => Promise<void>) {
    const work = queue.then(fn);
    queue = work.catch(() => {});
    return work;
  }
  async function acquire() {
    lock ??= await deps.lock();
    if (!lock) throw new Error("Linux is open in another tab");
  }
  async function release() {
    const held = lock;
    lock = null;
    await held?.release();
  }
  function dispose() {
    client?.terminate();
    client = undefined;
    ready = false;
    reply = undefined;
    const message = new TextEncoder().encode("\r\n[Linux has shut down]\r\n");
    for (const listeners of sessions.values()) for (const cb of listeners) cb(message);
    sessions.clear();
  }
  function receive(m: FromWorker) {
    reply?.(m);
    if (m.t === "pty-data") {
      for (const cb of sessions.get(m.id) ?? []) cb(m.bytes);
    }
    if (m.t === "pty-exit") {
      const message = new TextEncoder().encode(
        m.code === -1
          ? "\r\n[Linux could not open or continue this shell]\r\n"
          : `\r\n[Linux shell exited with status ${String(m.code)}]\r\n`,
      );
      for (const cb of sessions.get(m.id) ?? []) cb(message);
      sessions.delete(m.id);
    }
    if (m.t === "progress") {
      opts.onBootProgress?.({ stage: "starting", installed: true, mode: "debian" });
      for (const cb of activity) cb({ tool: "Debian", phase: "preparing", loaded: 0, total: 0 });
    }
    if (m.t === "error" && !m.op && ready) {
      dispose();
      void release();
    }
  }
  function exchange(
    send: () => void,
    success: "booted" | "exited" | "launched",
    op: "boot" | "shutdown" | "exec-detached",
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
            new Error(/JSPI/i.test(m.message) ? "This browser lacks JSPI support" : m.message),
          );
        }
      };
      send();
    });
  }
  async function boot() {
    if (ready) return;
    starting = true;
    try {
      opts.onBootProgress?.({ stage: "preparing", mode: "debian" });
      await acquire();
      await deps.persist();
      const image = await (opts.resolveImage ?? resolveDebianImage)();
      const identity = await deps.identity();
      user = unixUserName(identity.screenName ?? "");
      const version = deps.version();
      if (version && version !== image.version) {
        needsReset = true;
        (opts.ctl?.notify ?? deps.notify)(
          "The Debian image changed. Linux will reset the system and keep your home folder.",
        );
      }
      const engine = (opts.startEngine ?? startEngine)();
      client = engine;
      engine.on(receive);
      await exchange(
        () => {
          engine.post({
            t: "boot",
            imageUrl: image.url,
            imageBytes: image.bytes,
            imageSha256: image.sha256,
            imageCache: "linux-debian-" + image.version,
            dataDisk: { name: "linux-debian", backend: "opfs" },
            cmdline: buildCmdline({
              user,
              host: unixHostName(identity.host),
              reset: needsReset ? "system" : undefined,
            }),
            memoryMiB: 1024,
          });
        },
        "booted",
        "boot",
      );
      for (const cb of activity) cb(null);
      deps.record(image.version);
      needsReset = false;
      ready = true;
      opts.onBootProgress?.({ stage: "ready", mode: "debian" });
    } catch (err) {
      dispose();
      for (const cb of activity) cb(null);
      await release();
      opts.onBootProgress?.({ stage: "error", mode: "debian", message: String(err) });
      throw err;
    } finally {
      starting = false;
    }
  }
  function ensureBooted() {
    if (bootPromise) return bootPromise;
    const pending = queued(boot).finally(() => {
      if (bootPromise === pending) bootPromise = undefined;
    });
    bootPromise = pending;
    return pending;
  }
  async function stop() {
    const engine = client;
    try {
      if (engine)
        await exchange(
          () => {
            engine.post({ t: "shutdown" });
          },
          "exited",
          "shutdown",
        );
    } finally {
      dispose();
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
      const listeners = new Set<(b: Uint8Array) => void>();
      sessions.set(id, listeners);
      engine.post({ t: "pty-open", id, cols, rows, user });
      return {
        write(b) {
          if (sessions.has(id))
            engine.post({
              t: "pty-input",
              id,
              bytes: typeof b === "string" ? new TextEncoder().encode(b) : b,
            });
        },
        resize(cols, rows) {
          if (sessions.has(id)) engine.post({ t: "pty-resize", id, cols, rows });
        },
        onData(cb) {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        kill() {
          if (sessions.delete(id)) engine.post({ t: "pty-kill", id });
        },
      };
    },
    launchGuestApp(cmd) {
      return queued(async () => {
        await boot();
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
      bootPromise = undefined;
      return queued(async () => {
        try {
          await stop();
        } finally {
          if (releaseLock) await release();
        }
      });
    },
    reset({ deleteHome }) {
      bootPromise = undefined;
      return queued(async () => {
        await acquire();
        try {
          await stop();
          if (deleteHome) {
            await deps.erase();
            needsReset = false;
          } else needsReset = true;
          await boot();
        } catch (error) {
          await release();
          throw error;
        }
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
