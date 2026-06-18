// kernel-service.js — the singleton linux-wasm kernel behind the Linux app
// (ticket #74, docs/linux.md §13.1). ONE kernel boots and stays resident as a
// background service (tray icon; survives all windows closing — booting is
// expensive); each terminal window binds its own hvc console. Relaunch / "New
// Terminal" opens another window on the same kernel; "Shut Down" tears it down.
//
// Instantiated by the Linux app's create() closure (NOT module-level state), so
// its lifetime tracks the app's registry record — which the tray icon keeps
// alive across window closes. A fresh create() builds a fresh service.

import { bootNixSystem, makeConsoleSession } from "../../vendor/linux-wasm/runtime/index.js";
import { withCtlDevice } from "./ctl-mount.js";
import { getWaylandCompositor } from "./wayland-compositor.js";
import * as vfs from "../vfs/index.js";

// The vendored engine + its build artifacts (vmlinux.wasm, initramfs.cpio.gz,
// store.json, nix-cache/) live under vendor/linux-wasm/; bootNixSystem resolves
// the four artifacts under this baseUrl, wires the read-only /nix closure store
// + /nix-cache binary cache, and boots. The engine is synced from nix-wasm — pc
// never builds or hand-edits it (see vendor/linux-wasm/SOURCE.md).
const ARTIFACTS_BASE = new URL("../../vendor/linux-wasm/", import.meta.url).href;

/** Await up to `maxFrames` animation frames or `maxMs`, whichever comes first —
 *  lets Greenfield's rAF-driven deferred flushes (xdg_surface.configure) run so
 *  the bridge can collect their bytes before settling the guest's SAB. Pure
 *  helper (no app state). */
function drainFrames(maxFrames, maxMs) {
  return new Promise((resolve) => {
    let frames = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const tick = () => {
      if (done) return;
      if (++frames >= maxFrames) return finish();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(finish, maxMs);
  });
}

/**
 * @param {{ vfs?: any, ctl?: object }} [opts]
 */
export function createKernelService(opts = {}) {
  /** @type {any} */
  let handle = null;
  /** @type {Promise<any> | null} */
  let bootPromise = null;
  // Wayland (Phase 2 2c): the resolved Greenfield compositor, held so the
  // virtio_wl bridge's onOut can feed it SYNCHRONOUSLY (see the wayland option
  // below). Pre-warmed at boot; stays null until the ~12MB compositor loads.
  /** @type {import('./wayland-compositor.js').WaylandCompositor | null} */
  let compositorReady = null;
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
    // Wrap the real VFS with the /Ctl desktop-control device when the app injects
    // its seams (open/clipboard/notify), then hand it to the vendored engine. The
    // engine's boot.js no longer wraps ctl itself — pc owns ctl-mount.
    const baseVfs = opts.vfs || vfs;
    const wrappedVfs = opts.ctl ? withCtlDevice(baseVfs, opts.ctl) : baseVfs;
    // Pre-warm Greenfield so the synchronous wayland bridge (below) has a
    // resolved compositor by the time the guest first speaks Wayland.
    getWaylandCompositor()
      .then((c) => {
        compositorReady = c;
      })
      .catch((e) => console.error("[linux] Greenfield pre-warm failed", e));
    bootPromise = bootNixSystem({
      vfs: wrappedVfs,
      baseUrl: ARTIFACTS_BASE,
      // Forward kernel/device diagnostic logs to the console only when explicitly
      // enabled (Wayland shm/surface debugging) — gated so normal sessions stay
      // quiet. Set `window.__linuxWlDebug = true` before boot to surface the
      // [virtio-wl] / [wayland] instrumentation.
      onLog:
        typeof window !== "undefined" && /** @type {any} */ (window).__linuxWlDebug
          ? (t) => console.debug(t)
          : undefined,
      onDownload, // closure-store lazy-blob progress → tray activity
      onModuleCached: onCompiled, // a streamed tool finished compiling → close the indicator
      // Wayland Phase 2 (2b/2c): bridge the guest virtio_wl device (kernel worker)
      // to the main-thread Greenfield compositor. A guest VFD_SEND's wayland
      // bytes arrive here; feed them into a Greenfield client and pipe the
      // compositor's replies back via `replyTo` (→ IN vring).
      //
      // `onOut` MUST be SYNCHRONOUS: the vendored boot.js bridge calls it inside
      // the worker's blocked SAB round-trip and reads the replies `replyTo`
      // accumulates by the time it RETURNS (Greenfield's onFlush fires
      // synchronously inside `client.connection.message`). An async feed (a
      // `.then`) would return before any reply was queued → the worker unblocks
      // with an empty reply → the guest's wl_display_roundtrip hangs forever.
      // So we PRE-WARM the compositor (kicked off below) and feed synchronously
      // against the resolved instance. The first OUT only arrives once the user
      // starts waylandproxyd in the guest, long after Greenfield (~12MB) loads.
      wayland: {
        onOut: async (clientId, buffer, fds, replyTo) => {
          const c = compositorReady;
          if (!c) {
            // Greenfield not loaded yet — drop this SEND's reply. The pre-warm
            // (started at boot) makes this practically unreachable; log it so a
            // genuine race is visible rather than a silent hang.
            console.warn("[linux] wayland OUT before compositor ready; dropping reply");
            return;
          }
          try {
            c.feedFromGuest(clientId, buffer, fds, replyTo);
            // Drain Greenfield's deferred flush queue before settling the SAB.
            // Greenfield emits some events (notably xdg_surface.configure after a
            // role-establishing commit) NOT synchronously but on a later turn —
            // microtasks AND a requestAnimationFrame (its commit/render is rAF-
            // driven). So yield microtasks, then await up to a few animation
            // frames (capped by a short timeout) so those onFlush callbacks run
            // and `replyTo` collects their bytes. Without this wl-eyes hangs
            // forever waiting for configure. The worker is parked in Atomics.wait
            // (15s budget), so this main-thread wait is safe.
            for (let i = 0; i < 2; i++) await Promise.resolve();
            await drainFrames(3, 120);
          } catch (e) {
            console.error("[linux] wayland feedFromGuest failed", e);
          }
        },
      },
    }).then((h) => {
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
