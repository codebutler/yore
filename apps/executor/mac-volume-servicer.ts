// createMacVolumeServicer — the browser-main half of Executor's Mac-volume
// sync-VFS (docs/vfs-sync-api-plan.md § Executor). It owns the
// SharedArrayBuffer ring, routes guest FS requests to a per-mount sidecar-aware
// `macVolumeBacking` over the real desktop VFS, and drains them with
// `Atomics.waitAsync` so the browser-main event loop never blocks — only the
// engine worker's runtime thread ever parks in `Atomics.wait`.
//
// MULTI-MOUNT (#660 "run from anywhere"): the guest client (the worker's
// per-mount VFSFS wrapper, apps/executor/executor-worker.ts) sends FULL
// guest paths, and a mount table dispatches each to the right VFS root.
// "/mac" ↔ /Home/Library/executor/Mac (the writable Mac disk) is mounted at boot;
// launching a classic app in place from elsewhere adds a READ-ONLY mount of
// its containing folder (an ISO, /Neighbors, /Home/Documents) at a fresh guest
// prefix, so the app runs without being copied into the Mac folder first.
// `addMount`/`removeMount` are the runtime seam.
//
// Wake protocol (mirrors the futex transport, sdk/system/kernel/futex.ts): the
// guest client stores TURN_SERVICER, `Atomics.notify(ctrl, I_TURN)`, then
// `Atomics.wait(ctrl, I_TURN, TURN_SERVICER)`. Here we park on
// `waitAsync(ctrl, I_TURN, TURN_WORKER)`; the notify resolves it, we
// `service()` (which writes the response, stores TURN_WORKER, notifies the
// guest awake), and re-arm. No lost wakeups: re-arming after the guest already
// flipped the slot returns "not-equal" immediately and services at once.
//
// DOM-free (SAB + Atomics + the injected VFS only): registered in
// tsconfig.nodom.json.

import {
  createSab,
  viewsOf,
  createServicer,
  I_TURN,
  TURN_WORKER,
} from "../../sdk/system/kernel/futex.ts";
import { VfsError } from "../../sdk/system/kernel/wasi.ts";
import { macVolumeBacking, type MacStorage, type MacVfsApi } from "./mac-volume-backing.ts";

/** Minimal Atomics.waitAsync typing (lib.dom doesn't yet declare it everywhere).
 * Returns a synchronous "not-equal" or an async Promise resolving on notify. */
type WaitAsync = (
  typedArray: Int32Array,
  index: number,
  value: number,
) =>
  | { async: false; value: "not-equal" | "timed-out" }
  | { async: true; value: Promise<"ok" | "timed-out"> };

/** One guest mount: a guest path prefix → an absolute VFS root. */
export interface MacMount {
  /** Guest path the mount appears at, e.g. "/mac" or "/ext-0". */
  prefix: string;
  /** Absolute VFS path it serves, e.g. the Mac folder or the user's Documents. */
  rootDir: string;
  /** Reject guest writes with EROFS (in-place launches from ISO/Neighbors/read-only). */
  readOnly?: boolean;
  /** The files it serves from: what the Mac may see of them. */
  files: MacVfsApi;
}

export interface MacVolumeServicer {
  /** The SharedArrayBuffer the guest client attaches to. */
  readonly sab: SharedArrayBuffer;
  /** Service exactly one pending request. The drain loop calls this on wake;
   * exposed for tests and for a runtime without waitAsync that pumps it off a
   * pthread message. */
  serviceOnce(): Promise<void>;
  /** Add a mount at runtime (per-launch external app, #660). No-op if `prefix`
   * is already mounted. Pair with the C shim's `_pc_vfs_mount(prefix)`. */
  addMount(mount: MacMount): void;
  /** Drop a mount (unsubscribes its VFS watch). Pair with `_pc_vfs_unmount`. */
  removeMount(prefix: string): void;
  /** Stop the drain loop, unsubscribe all mounts, and wake any parked waiter so
   * teardown (terminateAllThreads) never leaves the loop or guest pthread parked.
   * Resolves once everything the guest wrote is stored. */
  stop(): Promise<void>;
}

/** Tells of changes others make, so that no old bytes are served. */
export interface SubscribableMacVfs {
  subscribe?(prefix: string, cb: (e: { path?: string }) => void): () => void;
}

/** A futex ring carved out of a larger SharedArrayBuffer — Executor maps the
 * guest's whole `wasmMemory` here with the fixed byte range at `_pc_vfs_ring()`,
 * so both the emulator pthread's `_pc_vfs_*` client and this servicer read/write
 * the same shared bytes without a standalone SAB the pthread can't receive. */
export interface RingRegion {
  buffer: SharedArrayBuffer;
  byteOffset: number;
  byteLength: number;
}

export interface MacVolumeServicerOptions {
  /** Initial mounts. More can be added later. */
  mounts: MacMount[];
  /** SAB data-region size; the read/write chunk cap. Default 256 KiB. Ignored
   * when `ring` is given (the ring's own length wins). */
  dataBytes?: number;
  /** Map an existing shared ring (the guest wasm heap) instead of allocating a
   * standalone SAB. When set, `.sab` returns `ring.buffer`. */
  ring?: RingRegion;
  /** Start the internal waitAsync drain loop (default true). Pass false to drive
   * `serviceOnce()` yourself — tests do this to run without waitAsync. */
  autoDrain?: boolean;
  /** Told when the storage is full, and asked before anything is given up. */
  storage?: Pick<MacStorage, "onFailed" | "onUnsaved" | "onPutBack" | "aside">;
}

export function createMacVolumeServicer(
  vfs: SubscribableMacVfs,
  opts: MacVolumeServicerOptions,
): MacVolumeServicer {
  const ring = opts.ring;
  const sab = ring ? ring.buffer : createSab(opts.dataBytes ?? 256 * 1024);
  const byteOffset = ring ? ring.byteOffset : 0;
  const byteLength = ring ? ring.byteLength : undefined;
  const v = viewsOf(sab, byteOffset, byteLength);

  // ── mount table ──
  // The C shim sends FULL guest paths; each routes to the mount whose prefix it
  // falls under. Each mount owns a sidecar-aware backing + a VFS subscription
  // that evicts its read cache on external (Filer-side) change so the guest
  // re-reads live. Longest-prefix match so nested mounts resolve unambiguously.
  interface Live extends MacMount {
    backing: ReturnType<typeof macVolumeBacking>;
    unsub: () => void;
  }
  const mounts: Live[] = [];
  // One for all: a file may be copied from one mount to another and then deleted.
  const storage: MacStorage = { ...opts.storage };
  const findMount = (p: string): Live | undefined => {
    let best: Live | undefined;
    for (const m of mounts)
      if (
        (p === m.prefix || p.startsWith(m.prefix + "/")) &&
        (!best || m.prefix.length > best.prefix.length)
      )
        best = m;
    return best;
  };
  const relOf = (p: string, m: Live): string => p.slice(m.prefix.length).replace(/^\/+/, "");

  function addMount(spec: MacMount): void {
    if (mounts.some((m) => m.prefix === spec.prefix)) return;
    const backing = macVolumeBacking(spec.files, spec.rootDir, storage);
    const unsub =
      vfs.subscribe?.(spec.rootDir === "/" ? "/" : spec.rootDir + "/", (e) => {
        if (e.path) backing.invalidatePath(e.path);
      }) ?? (() => {});
    mounts.push({ ...spec, readOnly: !!spec.readOnly, backing, unsub });
  }
  function removeMount(prefix: string): void {
    const i = mounts.findIndex((m) => m.prefix === prefix);
    if (i >= 0) {
      const mount = mounts[i];
      if (mount) mount.unsub();
      mounts.splice(i, 1);
    }
  }

  // Router backing consumed by createServicer: dispatch each full guest path.
  const enoent = (p: string): never => {
    throw new VfsError("ENOENT", p);
  };
  /** The change in service, if any: there is one request at a time. */
  let changing: Promise<unknown> = Promise.resolve();
  function change<T>(
    p: string,
    run: (files: Live["backing"], rel: string, m: Live) => Promise<T>,
  ): Promise<T> {
    const m = findMount(p);
    if (!m) return enoent(p);
    if (m.readOnly) throw new VfsError("EROFS", p);
    const done = run(m.backing, relOf(p, m), m);
    changing = done.catch(() => {}); // its caller hears of it
    return done;
  }
  const router = {
    stat: (p: string) => {
      const m = findMount(p);
      return m ? m.backing.stat(relOf(p, m)) : Promise.resolve(null);
    },
    list: (p: string) => {
      const m = findMount(p);
      return m ? m.backing.list(relOf(p, m)) : Promise.resolve([]);
    },
    read: (p: string, off: number, len: number) => {
      const m = findMount(p);
      return m ? m.backing.read(relOf(p, m), off, len) : enoent(p);
    },
    write: (p: string, off: number, bytes: Uint8Array) =>
      change(p, (files, rel) => files.write(rel, off, bytes)),
    truncate: (p: string, size: number) => change(p, (files, rel) => files.truncate(rel, size)),
    mkdir: (p: string) => change(p, (files, rel) => files.mkdir(rel)),
    remove: (p: string) => change(p, (files, rel) => files.remove(rel)),
    move: (src: string, dst: string) =>
      change(src, (files, rel, m) => {
        if (findMount(dst) !== m) throw new VfsError("EXDEV", dst); // cross-mount move
        return files.move(rel, relOf(dst, m));
      }),
  };
  const servicer = createServicer(sab, router, { byteOffset, byteLength });

  opts.mounts.forEach(addMount);

  let stopped = false;
  const readStopped = () => stopped;
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;

  async function drain(): Promise<void> {
    if (!waitAsync) return; // no waitAsync: caller pumps serviceOnce() instead
    while (!stopped) {
      const w = waitAsync(v.ctrl, I_TURN, TURN_WORKER);
      if (w.async) {
        const r = await w.value;
        if (r === "timed-out") continue;
      }
      if (readStopped()) break;
      // The slot is now TURN_SERVICER (a real request) — anything else was a
      // stop() notify already handled by the `stopped` check above.
      try {
        await servicer.service();
      } catch (e) {
        console.warn("[executor] mac-volume servicer error:", e);
      }
    }
  }

  if (opts.autoDrain !== false) void drain();

  return {
    sab,
    serviceOnce: () => servicer.service(),
    addMount,
    removeMount,
    async stop() {
      stopped = true;
      const all = mounts.splice(0);
      for (const m of all) m.unsub();
      try {
        Atomics.notify(v.ctrl, I_TURN);
      } catch {
        /* a non-shared buffer (some test paths) can't be notified — fine */
      }
      // A Mac that is ended doesn't wait for its answer, but the change goes on.
      // What only reads is not waited for: a neighbor may be gone.
      await changing;
      for (const m of all) await m.backing.settle(); // each may ask something
    },
  };
}
