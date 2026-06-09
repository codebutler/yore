// boot.js — boot/attach the linux-wasm kernel as a singleton service and mount
// pc's VFS into it over 9P (ticket #74, docs/linux.md §9/§13).
//
// Wiring:
//   - compile vmlinux.wasm + load the initramfs (BusyBox + pc-init),
//   - create the SAB 9P ring and run the 9P server ON THIS THREAD via
//     transport.run() (an Atomics.waitAsync loop — non-blocking), so it can use
//     the real `js/vfs` (which is window-bound and can't run in a worker). The
//     kernel's task-workers are the ones that block (on the ring's reply word),
//     not the UI thread,
//   - hand the ring into the kernel host (vendor/linux-wasm/runtime), which
//     spawns a Web Worker per CPU/task over a shared WebAssembly.Memory. Each
//     task worker's wasm_driver_9p_request drives the ring → our 9P server.
//
// `bootLinux()` returns a handle: `write(bytes|string)` feeds the console tty,
// `onData(cb)` receives console output, `kill()` tears the kernel down. That's
// the seam js/linux/session.js (LinuxSession) adapts to the V1 TerminalSession.

import { linux } from "../../vendor/linux-wasm/runtime/kernel-host.js";
import { Ring } from "./ninep/ring.js";
import { createNinePServer } from "./ninep/server.js";
import { createNinePTransport } from "./ninep/transport.js";

const DEFAULT_CMDLINE =
  "maxcpus=3 nohz_full=0,2-63 rcu_nocbs=0,2-63 root=/dev/ram0 rootfstype=ramfs init=/init console=hvc console=ttyS0";

const enc = new TextEncoder();

/**
 * Boot a linux-wasm kernel with pc's VFS mounted at /mnt/pc over 9P.
 *
 * @param {{
 *   vfs: any,                         // the async typed-record VFS (js/vfs in prod, MemVfs in tests)
 *   variant?: string,                 // 'wasm32_nommu' (default) | 'wasm64_nommu'
 *   vmlinuxUrl?: string,              // URL of the kernel wasm (default: the vendored artifact)
 *   initrdUrl?: string,               // URL of the initramfs.cpio.gz
 *   cmdline?: string,                 // kernel command line
 *   onData?: (text: string) => void,  // console output sink
 *   onLog?: (text: string) => void,   // host/diagnostic log sink
 * }} opts
 */
export async function bootLinux(opts) {
  const vfs = opts.vfs;
  const variant = opts.variant || "wasm32_nommu";
  const base = new URL("../../vendor/linux-wasm/", import.meta.url);
  const vmlinuxUrl = opts.vmlinuxUrl || new URL("vmlinux.wasm", base).href;
  const initrdUrl = opts.initrdUrl || new URL("initramfs.cpio.gz", base).href;
  const onData = opts.onData || (() => {});
  const onLog = opts.onLog || (() => {});

  const [vmlinux, initrd] = await Promise.all([
    WebAssembly.compile(await (await fetch(vmlinuxUrl)).arrayBuffer()),
    (await fetch(initrdUrl)).arrayBuffer(),
  ]);

  // 9P transport: ring + server, serviced on this thread (real VFS lives here).
  const ring = Ring.create(8, 65536);
  const transport = createNinePTransport({ ring, server: createNinePServer({ vfs }) });
  const serverLoop = transport.run(); // Atomics.waitAsync loop; resolves on stop()

  const workerUrl = new URL("../../vendor/linux-wasm/runtime/kernel-worker.js", import.meta.url);
  const os = await linux(
    workerUrl,
    variant,
    vmlinux,
    opts.cmdline || DEFAULT_CMDLINE,
    initrd,
    onLog,
    onData,
    ring.buffer,
  );

  let alive = true;
  return {
    /** Feed bytes/text to the console tty (stdin). */
    write(data) {
      os.key_input(typeof data === "string" ? data : new TextDecoder().decode(data));
    },
    /** Bytes currently destined for the console come through `onData`. */
    get ring() {
      return ring;
    },
    /** Stop the 9P server loop. (Worker teardown is the caller's concern.) */
    kill() {
      if (!alive) return;
      alive = false;
      transport.stop();
    },
    _serverLoop: serverLoop,
  };
}

export { DEFAULT_CMDLINE };
// (re-exported for callers that want to feed pre-encoded bytes)
export const encodeInput = (s) => enc.encode(s);
