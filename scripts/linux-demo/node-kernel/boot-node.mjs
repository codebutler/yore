// boot-node.mjs — boot the linux-wasm guest to a shell from Node (no browser).
// Reuses js/linux/boot.js + the nix-system wiring (closure store + nix-cache),
// returning a session with raw consoles + an expect API (send/waitForOutput).
import { terminateAllWorkers } from "./web-shims.mjs";
import { bootLinux } from "../../../js/linux/boot.js";
import { MemVfs } from "../../../js/linux/ninep/mem-vfs.js";
import { createNixClosureStore } from "../../../js/linux/nix-closure-store.js";
import { createNixCacheExport } from "../../../js/linux/nix-cache.js";

const VENDOR = new URL("../../../vendor/linux-wasm/", import.meta.url);
const u = (p) => new URL(p, VENDOR).href;
const dec = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function bootNode(opts = {}) {
  const vfs = opts.vfs || MemVfs.from(opts.seed || { Home: {} });
  const useNix = opts.nix !== false;
  const handle = await bootLinux({
    vfs,
    vmlinuxUrl: u("vmlinux.wasm"),
    initrdUrl: u("initramfs.cpio.gz"),
    consoleCount: opts.consoleCount,
    cmdline: opts.cmdline,
    onLog: opts.onLog,
    nixStore: useNix ? await createNixClosureStore(u("store.json")) : undefined,
    nixCache: useNix ? createNixCacheExport(u("nix-cache")) : undefined,
  });

  const transcripts = new Map();
  const tapped = new Set();
  const tap = (n) => {
    if (tapped.has(n)) return;
    transcripts.set(n, "");
    handle.console(n).onData((bytes) =>
      transcripts.set(n, transcripts.get(n) + dec.decode(bytes)),
    );
    tapped.add(n);
  };

  return {
    handle,
    consoleCount: handle.consoleCount,
    console: (n) => handle.console(n),
    snapshot(n = 0) {
      tap(n);
      return transcripts.get(n) || "";
    },
    send(s, n = 0) {
      handle.console(n).write(s);
    },
    async waitForOutput(re, ms = 15000, n = 0) {
      tap(n);
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (re.test(transcripts.get(n) || "")) return true;
        await sleep(200);
      }
      return false;
    },
    async waitForPrompt(ms = 45000, n = 0) {
      tap(n);
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const b = transcripts.get(n) || "";
        if (/panic/i.test(b)) throw new Error("KERNEL_PANIC");
        if (/[#$]\s*$/.test(b.trimEnd())) return true;
        await sleep(500);
      }
      return false;
    },
    kill() {
      handle.kill(); // stops the 9P Atomics.waitAsync loop
      terminateAllWorkers(); // terminates the kernel worker_threads workers
    },
  };
}
