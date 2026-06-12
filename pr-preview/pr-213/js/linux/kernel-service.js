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
import * as vfs from "../vfs/index.js";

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
    bootPromise = bootLinux({ vfs: opts.vfs || vfs, ctl: opts.ctl }).then((h) => {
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

    return makeConsoleSession(h.console(vt), {
      // Closing a window frees its console for reuse; the kernel stays running.
      // Reset the freed console so the next tenant starts clean: Ctrl-D (EOF)
      // makes the shell exit — inittab respawns a fresh /bin/sh on that hvc —
      // and reset() drops any buffered output before returning it to the pool.
      onKill: () => {
        try {
          const c = h.console(vt);
          c.write("\x04");
          c.reset();
        } catch {}
        freeList.push(vt);
      },
    });
  }

  /** Tear the kernel down (Shut Down): stop the 9P server + drop all state. */
  function shutdown() {
    handle?.kill();
    handle = null;
    bootPromise = null;
    nextConsole = 0;
    freeList.length = 0;
  }

  return { ensureBooted, openConsole, shutdown, isBooted, hasFreeConsole };
}
