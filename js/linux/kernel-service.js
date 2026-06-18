// kernel-service.js — the singleton linux-wasm kernel behind the Linux app
// (ticket #74, docs/linux.md §13.1). ONE kernel boots and stays resident as a
// background service (tray icon; survives all windows closing — booting is
// expensive); each terminal window binds its own hvc console. Relaunch / "New
// Terminal" opens another window on the same kernel; "Shut Down" tears it down.
//
// Instantiated by the Linux app's create() closure (NOT module-level state), so
// its lifetime tracks the app's registry record — which the tray icon keeps
// alive across window closes. A fresh create() builds a fresh service.

import { bootLinux } from "./boot.js";
import { makeConsoleSession } from "./session.js";
import { createNixCacheExport } from "./nix-cache.js";
import { createNixClosureStore } from "./nix-closure-store.js";
import * as vfs from "../vfs/index.js";

// The in-guest toolchain (nix, clang, wasm-ld, cc, make) is no longer served as a
// separate `tools`/`/opt/bin` export of loose binaries: it's folded into the Nix
// system closure (store.json below) and lands on PATH via the system profile, so
// `nix`/`clang`/`cc`/`make` are just store paths like any other package. The big
// binaries are fetched LAZILY by the closure store (store-content/, on first exec)
// — see nix-closure-store.js — so a session that never compiles never pays for them.
// Committed Nix binary cache of host-built wasm32-linux-musl packages (#141): a
// real `file://` store (nix-cache-info + <hash>.narinfo + nar/<hash>.nar + a
// manifest.json index) served same-origin + lazily. pc-init mounts it at
// /nix-cache and points nix.conf `substituters` at it, so in-guest `nix`
// substitutes prebuilt packages instead of building from source. Absent dir →
// the mount/substituter degrade gracefully (nix just finds nothing to fetch).
const NIX_CACHE_URL = new URL("../../vendor/linux-wasm/nix-cache", import.meta.url).href;
// Nix closure store manifest (#141 Phase B): a JSON index of the wasm-system
// closure (all /nix/store paths needed to boot the NixOS userspace). Served
// same-origin; createNixClosureStore fetches it lazily and presents the store
// paths as a read-only 9P export mounted at /nix in the guest. Absent file →
// boot still succeeds (the 9P mount is skipped when nixStore is undefined).
const STORE_MANIFEST_URL = new URL("../../vendor/linux-wasm/store.json", import.meta.url).href;

/**
 * @param {{ vfs?: any, ctl?: object }} [opts]
 */
export function createKernelService(opts = {}) {
  /** @type {{ consoleCount: number, console(vt: number): any, kill(): void } | null} */
  let handle = null;
  /** @type {Promise<any> | null} */
  let bootPromise = null;
  let nextConsole = 0;
  /** @type {number[]} freed console indices, reused before allocating new ones */
  const freeList = [];
  /** @type {Set<{ hangup(text?: string): void }>} live sessions, for shutdown hangup */
  const sessions = new Set();

  // pc (#141): tool-loading activity, so the Linux app can show a tray/toast
  // indicator while a big tool binary (nix.wasm ~16MB, clang.wasm ~57MB) is
  // fetched + compiled on its first exec. ONE slot — loads are effectively
  // serialized (you run a tool, wait, it's cached). `phase` is 'download' (real
  // bytes, from the closure store's lazy blob fetch) then 'preparing' (the opaque
  // stream+compile tail, closed by the host's on_module_cached). null = idle.
  /** @type {{ tool: string, loaded: number, total: number, phase: 'download'|'preparing' } | null} */
  let activity = null;
  /** @type {Set<(a: typeof activity) => void>} */
  const activityListeners = new Set();
  const emitActivity = () => {
    for (const cb of activityListeners) {
      try {
        cb(activity);
      } catch {}
    }
  };
  /** Subscribe to tool-load activity; fires immediately with the current state.
   *  @param {(a: typeof activity) => void} cb @returns {() => void} unsubscribe */
  function onActivity(cb) {
    activityListeners.add(cb);
    cb(activity);
    return () => activityListeners.delete(cb);
  }
  // closure-store lazy-blob download progress → activity.
  const onDownload = (ev) => {
    if (ev.error) {
      if (activity && activity.tool === ev.tool) {
        activity = null;
        emitActivity();
      }
    } else if (ev.done) {
      activity = { tool: ev.tool, loaded: ev.total, total: ev.total, phase: "preparing" };
      emitActivity();
    } else {
      activity = { tool: ev.tool, loaded: ev.loaded, total: ev.total, phase: "download" };
      emitActivity();
    }
  };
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

  /** Whether a free hvc console is available. Lets the app avoid opening a dead
   *  window once all consoles are in use. (Not booted yet → console 0 is free.) */
  function hasFreeConsole() {
    if (!handle) return true;
    return freeList.length > 0 || nextConsole < handle.consoleCount;
  }

  function ensureBooted() {
    if (bootPromise) return bootPromise;
    // opts.ctl (the /Ctl desktop-control seams) is injected by the Linux app and
    // threaded to boot.js, which mounts /Ctl over 9P.
    const nixCache = createNixCacheExport(NIX_CACHE_URL);
    bootPromise = createNixClosureStore(STORE_MANIFEST_URL, { onProgress: onDownload })
      .then((nixStore) =>
        bootLinux({
          vfs: opts.vfs || vfs,
          ctl: opts.ctl,
          nixCache,
          nixStore,
          onModuleCached: onCompiled,
        }),
      )
      .then((h) => {
        handle = h;
        return h;
      });
    return bootPromise;
  }

  /**
   * Boot the kernel if needed, then bind the next free hvc console as a
   * TerminalSession. Throws if every console is already in use.
   * @returns {Promise<{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }>}
   */
  async function openConsole() {
    const h = await ensureBooted();
    let vt;
    if (freeList.length) vt = /** @type {number} */ (freeList.pop());
    else if (nextConsole < h.consoleCount) vt = nextConsole++;
    else throw new Error(`Linux: all ${h.consoleCount} terminals are already open`);

    const session = makeConsoleSession(h.console(vt), {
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
    return session;
  }

  /** Tear the kernel down (Shut Down): stop the 9P server + drop all state.
   *  Tabs still attached to a console get a final "[Linux has shut down]"
   *  notice (hangup) — the windows are the Terminal app's, so they stay open. */
  function shutdown() {
    // (hangup → kill → onKill deletes the entry; deleting the CURRENT entry
    // during Set iteration is safe per spec)
    for (const s of sessions) s.hangup();
    sessions.clear();
    handle?.kill();
    handle = null;
    bootPromise = null;
    nextConsole = 0;
    freeList.length = 0;
    if (activity) {
      activity = null;
      emitActivity();
    }
  }

  return { ensureBooted, openConsole, shutdown, isBooted, hasFreeConsole, onActivity };
}
