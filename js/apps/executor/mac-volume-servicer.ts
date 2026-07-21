// createMacVolumeServicer — the browser-main half of Executor's /mac volume
// bridge (#660 Strategy B, docs/vfs-sync-api-plan.md § Executor). It owns the
// SharedArrayBuffer, backs it with the sidecar-aware `macVolumeBacking` over the
// real desktop VFS, and drains guest FS requests with `Atomics.waitAsync` so the
// browser-main event loop never blocks — only the guest's emulator pthread ever
// parks in `Atomics.wait`.
//
// This is the servicer + drain loop step 3 of Strategy B. The OTHER half — the
// guest's native `pc_vfs` volume backend + non-proxied `_pc_vfs_*` emscripten
// imports that drive this SAB — is a C++ source patch + emscripten rebuild
// (vendor/executor/patches/), which can't run in the container. So this module
// ships tested against a driven SAB (the servicer + backing round-trip) but is
// NOT yet wired into executor-window.ts, which stays on `createVfsMirror` until
// the rebuilt engine exports the `pc_vfs` hooks. Wiring it in — and deleting the
// mirror for /mac — is the rebuild PR, verified in-browser end-to-end.
//
// Wake protocol (mirrors the futex transport, js/kernel/wasi/futex.ts): the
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
} from "../../kernel/wasi/futex.ts";
import { macVolumeBacking, type MacVfsApi } from "./mac-volume-backing.ts";

/** Minimal Atomics.waitAsync typing (lib.dom doesn't yet declare it everywhere).
 * Returns a synchronous "not-equal" or an async Promise resolving on notify. */
type WaitAsync = (
  typedArray: Int32Array,
  index: number,
  value: number,
) =>
  | { async: false; value: "not-equal" | "timed-out" }
  | { async: true; value: Promise<"ok" | "timed-out"> };

export interface MacVolumeServicer {
  /** The SharedArrayBuffer the guest client attaches to. */
  readonly sab: SharedArrayBuffer;
  /** Service exactly one pending request. The drain loop calls this on wake;
   * exposed for tests and for a runtime without waitAsync that pumps it off a
   * pthread message. */
  serviceOnce(): Promise<void>;
  /** Stop the drain loop, unsubscribe, and wake any parked waiter so teardown
   * (terminateAllThreads) never leaves the loop or the guest pthread parked. */
  stop(): void;
}

/** A js/vfs that can also be subscribed to for external-change invalidation. */
export interface SubscribableMacVfs extends MacVfsApi {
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
  /** Absolute VFS path the mount maps to (default "/mac" ↔ /Home/Library/Mac). */
  rootDir?: string;
  /** SAB data-region size; the read/write chunk cap. Default 256 KiB. Ignored
   * when `ring` is given (the ring's own length wins). */
  dataBytes?: number;
  /** Map an existing shared ring (the guest wasm heap) instead of allocating a
   * standalone SAB. When set, `.sab` returns `ring.buffer`. */
  ring?: RingRegion;
  /** Start the internal waitAsync drain loop (default true). Pass false to drive
   * `serviceOnce()` yourself — tests do this to run without waitAsync. */
  autoDrain?: boolean;
}

export function createMacVolumeServicer(
  vfs: SubscribableMacVfs,
  opts: MacVolumeServicerOptions = {},
): MacVolumeServicer {
  const rootDir = opts.rootDir ?? "/mac";
  const ring = opts.ring;
  const sab = ring ? ring.buffer : createSab(opts.dataBytes ?? 256 * 1024);
  const byteOffset = ring ? ring.byteOffset : 0;
  const byteLength = ring ? ring.byteLength : undefined;
  const v = viewsOf(sab, byteOffset, byteLength);
  const backing = macVolumeBacking(vfs, rootDir);
  const servicer = createServicer(sab, backing, { byteOffset, byteLength });

  // External (Filer-side) changes under the mount evict the plain-file read
  // cache so the guest re-reads live. Sidecars need no push — they synthesize
  // from the current record on every read — so the mirror's inbound seed/push
  // is simply gone.
  const unsub =
    vfs.subscribe?.(rootDir === "/" ? "/" : rootDir + "/", (e) => {
      if (e.path) backing.invalidatePath(e.path);
    }) ?? (() => {});

  let stopped = false;
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;

  async function drain(): Promise<void> {
    if (!waitAsync) return; // no waitAsync: caller pumps serviceOnce() instead
    while (!stopped) {
      const w = waitAsync(v.ctrl, I_TURN, TURN_WORKER);
      if (w.async) {
        const r = await w.value;
        if (r === "timed-out") continue;
      }
      if (stopped) break;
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
    stop() {
      stopped = true;
      unsub();
      try {
        Atomics.notify(v.ctrl, I_TURN);
      } catch {
        /* a non-shared buffer (some test paths) can't be notified — fine */
      }
    },
  };
}
