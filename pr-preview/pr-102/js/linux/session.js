// session.js — LinuxSession: adapt the linux-wasm kernel's console to the V1
// TerminalSession seam ({ write, onData, resize, kill }), so the Terminal app
// renders a real-Linux shell exactly like it renders the V1 JS shell (§13).
//
// Boots a kernel (boot.js) wired to pc's real VFS, mounted at /mnt/pc over 9P.
// Console output is buffered until the renderer attaches so the boot log isn't
// lost in the gap between boot and onData().

import { bootLinux } from "./boot.js";
import * as vfs from "../vfs/index.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Open a Linux terminal session. Same shape as the V1 openSession(): a byte
 * duplex the renderer wires to.
 * @param {{ vfs?: any, winsize?: { cols: number, rows: number } }} [opts]
 * @returns {Promise<{ write(b: Uint8Array|string): void, onData(cb: (b: Uint8Array)=>void): () => void, resize(c: number, r: number): void, kill(): void }>}
 */
export async function openLinuxSession(opts = {}) {
  const sinks = new Set();
  let buffer = []; // boot output collected before a renderer attaches

  const handle = await bootLinux({
    vfs: opts.vfs || vfs,
    onData: (text) => {
      const bytes = enc.encode(text);
      if (sinks.size === 0) {
        buffer.push(bytes);
        return;
      }
      for (const cb of sinks) cb(bytes);
    },
  });

  return {
    write(data) {
      handle.write(typeof data === "string" ? data : dec.decode(data));
    },
    onData(cb) {
      sinks.add(cb);
      if (buffer.length) {
        for (const b of buffer) cb(b);
        buffer = [];
      }
      return () => sinks.delete(cb);
    },
    // The wasm console (hvc0) is fixed-size for now; TIOCSWINSZ is a follow-up.
    resize() {},
    kill() {
      handle.kill();
    },
  };
}
