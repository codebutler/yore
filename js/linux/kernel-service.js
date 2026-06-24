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
import * as vnet from "../vnet/index.js";
import { ensurePackageBytes } from "../packages/install.js";

// The vendored engine + its small build artifacts (vmlinux.wasm,
// initramfs.cpio.gz, nix-cache/) live under vendor/linux-wasm/; bootNixSystem
// resolves vmlinux/initramfs/nix-cache under this baseUrl. The large base /nix
// image (base.squashfs, ~53MB) is NOT vendored — it's downloaded on demand from
// R2 via the disc-package installer and passed in as `squashfs` (see ensureBooted
// below); the guest mounts it off a virtio-blk device as the /nix overlay
// lowerdir. The engine is synced from nix-wasm — pc never builds or hand-edits it
// (see vendor/linux-wasm/SOURCE.md).
const ARTIFACTS_BASE = new URL("../../vendor/linux-wasm/", import.meta.url).href;

/**
 * @param {{ vfs?: any, ctl?: object }} [opts]
 */
export function createKernelService(opts = {}) {
  /** @type {any} */
  let handle = null;
  /** @type {Promise<any> | null} */
  let bootPromise = null;
  /** @type {{ id: string, detach(): void } | null} active vnet tap port for the guest NIC */
  let netPort = null;
  // Wayland: the resolved Greenfield compositor, held so the virtio_wl bridge's
  // sendOut can feed it (see the wayland option below). Pre-warmed at boot; stays
  // null until the ~12MB compositor loads.
  /** @type {import('./wayland-compositor.js').WaylandCompositor | null} */
  let compositorReady = null;
  // Wayland (Phase 4a): a dedicated hvc console reserved for the Wayland control
  // shell — waylandproxyd runs here, and `launchGuestApp` writes its client
  // commands here too. Reserved out of the user terminal pool (the LAST console
  // index) so `openConsole()` never hands a Terminal window the proxy's shell.
  // Allocated lazily on first ensureWaylandProxy(); -1 = not yet reserved.
  let wlConsoleVt = -1;
  /** @type {Promise<void> | null} idempotent waylandproxyd-startup, per boot. */
  let wlProxyPromise = null;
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
    bootPromise = (async () => {
      // The base /nix system image (squashfs) is downloaded once from R2 via the
      // disc-package installer (Setup wizard + sha256 verify + version/update +
      // offline persistence), then handed to the guest kernel's virtio-blk device,
      // which mounts the raw squashfs as the /nix overlay lowerdir. It is NOT
      // vendored in git and NOT mounted as a pc /Discs volume — ensurePackageBytes
      // runs the same flow as ensureDisc but returns bytes (identity mount). (#43)
      const squashfs = await ensurePackageBytes("linux-base");
      return bootNixSystem({
        squashfs,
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
        // Wayland: bridge the guest virtio_wl device (kernel worker) to the
        // main-thread Greenfield compositor. A guest VFD_SEND's wayland bytes arrive
        // here; we feed them into a Greenfield client. The compositor's responses
        // flow back over the IN queue via the `pushIn` sink wired below.
        //
        // Phase 4f: `sendOut` is FIRE-AND-FORGET. The guest's VFD_SEND already
        // completed on its synchronous OUT ack; here we just feed the bytes into
        // Greenfield. Everything Greenfield emits in response — replies,
        // xdg_surface.configure, pointer/keyboard, frame callbacks, the keymap fd —
        // flows back ASYNCHRONOUSLY over the IN queue via the compositor's `pushIn`
        // sink (installed below). No SAB round-trip, no synchronous reply window, no
        // deferred-flush drain: Wayland events are async by nature, and forcing a
        // bounded synchronous window dropped steady-state frame callbacks (the
        // animation stall). The first OUT only arrives once the user starts
        // waylandproxyd in the guest, long after Greenfield (~12MB) pre-warms.
        wayland: {
          sendOut: (clientId, buffer, fds) => {
            const c = compositorReady;
            if (!c) {
              // Greenfield not loaded yet — drop this SEND. The pre-warm (started at
              // boot) makes this practically unreachable; log a genuine race.
              console.warn("[linux] wayland OUT before compositor ready; dropping");
              return;
            }
            try {
              c.feedFromGuest(clientId, buffer, fds);
            } catch (e) {
              console.error("[linux] wayland feedFromGuest failed", e);
            }
          },
          // The guest closed a ctx vfd — its Wayland client exited (window ×, or the
          // app quit on its own). Tear down the matching Greenfield client now so
          // its window closes immediately and the compositor stops pumping events to
          // a dead ctx (otherwise it lingered until a 2s safety timeout, flooding the
          // guest with "recv for unknown vfd_id" until then).
          onClose: (clientId) => {
            try {
              compositorReady?.destroyGuestClient(clientId);
            } catch (e) {
              console.error("[linux] wayland onClose failed", e);
            }
          },
        },
      }).then(async (h) => {
        handle = h;
        // Wayland Phase 4f: wire the SINGLE async server→guest IN sink. EVERY event
        // Greenfield emits — replies, configure, pointer/keyboard, frame callbacks,
        // wl_buffer.release, and server→client fds (the keymap) — goes over the IN
        // vring + IRQ via the boot handle's `pushIn`, which wakes the parked guest.
        const wire = (c) =>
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
            netPort = vnet.addPort(h.net, { mac: "52:54:00:cb:00:02" });
            h.net.setLinkUp(vnet.isEnabled());
          } catch (e) {
            console.warn("[linux] vnet attach failed — guest will have no network:", e);
            h.net.setLinkUp(false);
          }
        }
        return h;
      });
    })();
    return bootPromise;
  }

  /**
   * Boot the kernel if needed, then bind the next free hvc console as a
   * TerminalSession. Throws if every console is already in use.
   *
   * Phase 4d: automatically starts waylandproxyd (idempotent, fire-and-forget)
   * so that `wl-eyes` (and any other Wayland client) just works. The Wayland
   * env (WAYLAND_DISPLAY, XDG_RUNTIME_DIR) is now baked into /etc/profile in
   * the guest image — no typed injection needed.
   *
   * @returns {Promise<{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }>}
   */
  async function openConsole() {
    const h = await ensureBooted();
    let vt;
    if (freeList.length) vt = /** @type {number} */ (freeList.pop());
    else if (nextConsole < userConsoleCount()) vt = nextConsole++;
    else throw new Error(`Linux: all ${userConsoleCount()} terminals are already open`);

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

    // Phase 4d — Wayland session auto-start.
    //
    // Start waylandproxyd (idempotent, fire-and-forget) so it is up before the
    // user types their first Wayland command. WAYLAND_DISPLAY and XDG_RUNTIME_DIR
    // are set silently via /etc/profile in the guest image — no typed injection.
    ensureWaylandProxy().catch((e) =>
      console.warn("[linux] ensureWaylandProxy failed on console open:", e),
    );

    return session;
  }

  // --- Wayland (Phase 4a): auto-start the proxy + launch guest GUI apps -------
  //
  // M1: start `waylandproxyd` ONCE per boot on the reserved control console
  // (hvc{N-1}, kept out of the Terminal pool by userConsoleCount). The guest's
  // autologin shell already runs on that console (inittab), so we just drive it:
  // export the Wayland env, then launch the proxy in the background. Idempotent —
  // `wlProxyPromise` caches the in-flight/finished startup; relaunching the Linux
  // app builds a fresh service (and on a fresh boot wlProxyPromise is null again).
  //
  // The compositor is pre-warmed at boot (ensureBooted); the proxy's first OUT
  // round-trip needs it resolved, so we await it before returning.
  function ensureWaylandProxy() {
    if (wlProxyPromise) return wlProxyPromise;
    wlProxyPromise = (async () => {
      const h = await ensureBooted();
      // Reserve the control console (last index) on first use.
      if (wlConsoleVt < 0) wlConsoleVt = h.consoleCount - 1;
      const c = h.console(wlConsoleVt);
      // Greenfield (~12MB) must be loaded before the proxy speaks Wayland; the
      // boot pre-warm started it, so await the resolved instance here.
      if (!compositorReady) {
        try {
          compositorReady = await getWaylandCompositor();
        } catch (e) {
          console.error("[linux] Greenfield load failed; Wayland apps unavailable", e);
          throw e;
        }
      }
      // Drive the control shell: env + background proxy. WAYLAND_DISPLAY/
      // XDG_RUNTIME_DIR are what stock libwayland clients read; the proxy serves
      // $XDG_RUNTIME_DIR/wayland-0. `2>/dev/null` keeps the control console quiet.
      c.write("export XDG_RUNTIME_DIR=/tmp\n");
      c.write("export WAYLAND_DISPLAY=wayland-0\n");
      c.write("waylandproxyd >/var/log/waylandproxyd.log 2>&1 &\n");
      // Give the proxy a beat to bind wayland-0 before any client connects.
      await new Promise((r) => setTimeout(r, 1000));
    })().catch((e) => {
      // Reset so a later attempt can retry (e.g. transient compositor load fail).
      wlProxyPromise = null;
      throw e;
    });
    return wlProxyPromise;
  }

  /**
   * M2: launch a guest Wayland GUI app from the pc UI. Ensures the proxy is up,
   * then runs the client in a detached SUBSHELL on the control console — its
   * toplevel surfaces appear as cb-windows (the compositor maps them). The app
   * inherits the Wayland env exported by ensureWaylandProxy on that same shell.
   *
   * `( cmd & )` (not a bare `cmd &`) reparents the client to init: when the user
   * closes its window (→ xdg_toplevel.close → the client exits) it's reaped by
   * init instead of becoming a defunct zombie under the idle launcher shell,
   * which never gets a prompt cycle to reap its own background jobs.
   * @param {string} cmd  guest command line, e.g. "wl-eyes" (already on PATH).
   */
  async function launchGuestApp(cmd) {
    await ensureWaylandProxy();
    const h = handle;
    if (!h) throw new Error("Linux: kernel not booted");
    h.console(wlConsoleVt).write(`( ${cmd} & )\n`);
  }

  /** Tear the kernel down (Shut Down): stop the 9P server + drop all state.
   *  Tabs still attached to a console get a final "[Linux has shut down]"
   *  notice (hangup) — the windows are the Terminal app's, so they stay open. */
  function shutdown() {
    // (hangup → kill → onKill deletes the entry; deleting the CURRENT entry
    // during Set iteration is safe per spec)
    for (const s of sessions) s.hangup();
    sessions.clear();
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
    if (activity) {
      activity = null;
      emitActivity();
    }
  }

  return {
    ensureBooted,
    openConsole,
    shutdown,
    isBooted,
    hasFreeConsole,
    onActivity,
    ensureWaylandProxy,
    launchGuestApp,
  };
}
