// js/apps/terminal/session.js — the V1 TerminalSession backend (§16): a byte
// duplex over the JS shell. Wires createShell (parser + expand + exec +
// readline + intrinsics) to the shared kernel, whose WASI runner runs real
// coreutils in a worker over the VFS-backed futex bridge. The app is backend-
// agnostic plumbing over { write, onData, resize, kill } — the seam V2 reuses.

import { createShell } from "../../shell/index.js";
import { getKernel } from "../../kernel/bootstrap.js";
import { loadCoreutils, loadBusybox, makeWorkerBinRunner } from "../../kernel/wasi/coreutils.js";
import * as vfs from "../../vfs/index.js";
import { openApp, quitApp, APPS } from "../../app-registry.js";
import { createVfsAdapter } from "./vfs-adapter.js";

// The shared kernel runs ONE wasiRunner over the desktop VFS, backed by both
// vendored multicall binaries (coreutils for ls/cat/… + busybox for
// grep/sed/awk); install it once (each package's module compile + applet list
// are cached by its loader). Returns the union of applet names for the shell.
let installed = null;
async function ensureBins(kernel, asyncVfs) {
  if (!installed) {
    installed = Promise.all([loadCoreutils(), loadBusybox()]).then((packages) => {
      kernel.setWasiRunner(makeWorkerBinRunner({ packages, asyncVfs }));
      return packages.flatMap((pkg) => pkg.applets);
    });
  }
  return installed;
}

// `open` / `quit` desktop handoffs go through the registry (never a cross-app
// import). v1 handles app ids; path-opening is a follow-up.
const desktop = {
  async open(target) {
    if (APPS[target]) return openApp(target);
    throw new Error(`${target}: not an app`);
  },
  async quit(target) {
    if (APPS[target]) return quitApp(target);
    throw new Error(`${target}: not running`);
  },
};

/**
 * Open a shell session. Returns the byte-duplex the renderer wires to.
 * @param {{ winsize?: { cols: number, rows: number }, cwd?: string }} [opts]
 */
export async function openSession(opts = {}) {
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
    desktop,
    env: { HOME: "/Home", USER: "user" },
    cwd: opts.cwd || "/Home",
    winsize: opts.winsize ?? { cols: 80, rows: 24 },
    isExternal: (n) => applets.includes(n) || Boolean(kernel.hasBuiltin?.(n)),
    commandNames: applets,
    history: [],
  });

  return {
    write: (bytes) => input.write(bytes),
    onData: (cb) => output.onData(cb),
    resize: (cols, rows) => {
      shell.scope.vars.COLUMNS = String(cols);
      shell.scope.vars.LINES = String(rows);
    },
    kill: () => shell.stop(),
    shell,
  };
}
