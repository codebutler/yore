// session.js — adapt the linux-wasm kernel's hvc consoles to the V1
// TerminalSession seam ({ write, onData, resize, kill }), so the Terminal app
// renders a real-Linux shell exactly like it renders the V1 JS shell (§13).
//
// makeConsoleSession() wraps ONE hvc console (a boot.js `console(vt)` seam) as a
// TerminalSession. openLinuxSession() is the STANDALONE path: it boots its own
// kernel and binds console 0 (used by the headless demos + tests). The Linux
// app instead shares ONE kernel across windows via js/linux/kernel-service.js,
// handing each window its own console.

import { bootLinux } from "./boot.js";
import * as vfs from "../vfs/index.js";

/**
 * Wrap one boot.js console seam as a V1 TerminalSession.
 * @param {{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void }} con
 * @param {{ onKill?: () => void }} [hooks]
 * @returns {{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }}
 */
export function makeConsoleSession(con, hooks = {}) {
  let killed = false;
  return {
    write(data) {
      if (!killed) con.write(data);
    },
    onData(cb) {
      return con.onData(cb);
    },
    // The hvc console size is fixed for now; TIOCSWINSZ is a follow-up
    // (a host winsize poll → hvc_resize in a later kernel patch).
    resize() {},
    kill() {
      if (killed) return;
      killed = true;
      hooks.onKill?.();
    },
  };
}

/**
 * Standalone Linux session: boot a fresh kernel and bind console 0 (the boot
 * log + first shell). Same shape as the V1 openSession(); used by the headless
 * demos/tests. The Linux app uses kernel-service.js (one kernel, N consoles).
 * @param {{ vfs?: any, winsize?: { cols: number, rows: number } }} [opts]
 * @returns {Promise<{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }>}
 */
export async function openLinuxSession(opts = {}) {
  const handle = await bootLinux({ vfs: opts.vfs || vfs });
  return makeConsoleSession(handle.console(0), { onKill: () => handle.kill() });
}
