// js/apps/terminal/session.js — the V1 TerminalSession backend (§16): a byte
// duplex over the JS shell. Wires createShell (parser + expand + exec +
// readline + intrinsics) to the shared kernel, whose WASI runner runs real
// coreutils in a worker over the VFS-backed futex bridge. The app is backend-
// agnostic plumbing over { write, onData, resize, kill } — the seam V2 reuses.

import { createShell } from "../../shell/index.ts";
import { getKernel } from "../../kernel/bootstrap.ts";
import {
  loadCoreutils,
  loadBusybox,
  loadFile,
  makeWorkerBinRunner,
} from "../../kernel/wasi/coreutils.ts";
import * as vfs from "../../vfs/index.js";
import { installHostCommands } from "../../host-commands.ts";
import { desktop } from "./desktop.ts";
import { createVfsAdapter } from "./vfs-adapter.ts";

// The shared kernel runs ONE wasiRunner over the desktop VFS, backed by the
// vendored wasm packages (coreutils for ls/cat/…, busybox for grep/sed/awk,
// and file/libmagic for `file`); install it once (each package's module
// compile + applet list are cached by its loader). Returns the union of applet
// names for the shell.
let installed: Promise<any[]> = null;
async function ensureBins(kernel: { setWasiRunner: (arg0: (ctx: any) => Promise<unknown>) => void; }, asyncVfs: { stat: (path: any) => Promise<{ type: string; size: any; }>; list: (path: any) => Promise<any>; read(path: any, offset?: number, length?: number): Promise<Uint8Array<ArrayBuffer>>; write(path: any, offset: any, bytes: any): Promise<any>; truncate(path: any, size: any): Promise<void>; mkdir(path: any): Promise<void>; remove(path: any): Promise<void>; }) {
  if (!installed) {
    installed = Promise.all([loadCoreutils(), loadBusybox(), loadFile()]).then((packages) => {
      kernel.setWasiRunner(makeWorkerBinRunner({ packages, asyncVfs }));
      // Desktop verbs (`open`, `quit`) are kernel JS builtins from the shared
      // host-command registry — resolved by exec.js's normal kernel.spawn
      // path, not shell intrinsics (#106 item 5).
      const hostNames = installHostCommands(kernel, desktop);
      return packages.flatMap((pkg) => pkg.applets).concat(hostNames);
    });
  }
  return installed;
}

/**
 * Open a shell session. Returns the byte-duplex the renderer wires to.
 * @param {{ winsize?: { cols: number, rows: number }, cwd?: string }} [opts]
 */
export async function openSession(opts: { winsize?: { cols: number; rows: number; }; cwd?: string; } = {}) {
  const kernel = getKernel();
  const adapter = createVfsAdapter(vfs);
  const applets = await ensureBins(kernel, adapter.sync);

  const input = kernel.pipe();
  const output = kernel.pipe();
  const shell = await createShell({
    input,
    output,
    kernel,
    vfs: adapter.execHook,
    env: { HOME: "/Home", USER: "user" },
    cwd: opts.cwd || "/Home",
    winsize: opts.winsize ?? { cols: 80, rows: 24 },
    isExternal: (n: any) => applets.includes(n) || Boolean(kernel.hasBuiltin?.(n)),
    commandNames: applets,
    history: [],
  });

  return {
    write: (bytes: any) => input.write(bytes),
    onData: (cb: any) => output.onData(cb),
    resize: (cols: any, rows: any) => shell.resize(cols, rows),
    kill: () => shell.stop(),
    shell,
  };
}
