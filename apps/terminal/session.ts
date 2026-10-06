// apps/terminal/session.js — the V1 TerminalSession backend (§16): a byte
// duplex over the JS shell. Wires createShell (parser + expand + exec +
// readline + intrinsics) to the shared kernel, whose WASI runner runs real
// coreutils in a worker over the VFS-backed futex bridge. The app is backend-
// agnostic plumbing over { write, onData, resize, kill } — the seam V2 reuses.

import { createShell } from "../../sdk/lib/sh.ts";
import { getKernel } from "../../sdk/system/kernel/internal/bootstrap.ts";
import {
  loadCoreutils,
  loadBusybox,
  loadFile,
  loadCurl,
  loadVim,
  loadViu,
  loadCaBundle,
  makeWorkerBinRunner,
} from "../../sdk/system/kernel/internal/wasi/coreutils.ts";
import { getSharedNetProvider } from "../../sdk/system/kernel/internal/wasi/net-backend.ts";
import * as vfs from "../../sdk/system/files.ts";
import { installHostCommands } from "../../sdk/system/commands.ts";
import { runSsh } from "../../sdk/net/ssh.ts";
import { runPing } from "../../sdk/lib/sh/internal/commands/ping-command.ts";
import { runIfconfig } from "../../sdk/lib/sh/internal/commands/ifconfig-command.ts";
import { desktop } from "../../sdk/lib/sh/internal/ash/desktop.ts";
import { createVfsAdapter } from "../../sdk/lib/sh/internal/ash/vfs-adapter.ts";

// The shared kernel runs ONE wasiRunner over the desktop VFS, backed by the
// vendored wasm packages (coreutils for ls/cat/…, busybox for grep/sed/awk/vi,
// file/libmagic for `file`, curl, and Vim 9.2 for `vim`); install it once
// (each package's module compile + applet list are cached by its loader).
// Returns the union of applet names for the shell.
let installed: Promise<string[]> | null = null;
async function ensureBins(
  kernel: ReturnType<typeof getKernel>,
  asyncVfs: ReturnType<typeof createVfsAdapter>["sync"],
) {
  if (!installed) {
    installed = Promise.all([
      loadCoreutils(),
      loadBusybox(),
      loadFile(),
      loadCurl(),
      loadVim(),
      loadViu(),
      loadCaBundle(),
    ]).then(([coreutils, busybox, file, curl, vim, viu, caBundle]) => {
      const packages = [coreutils, busybox, file, curl, vim, viu];
      // makeWorkerBinRunner's ctx type (WasiCtx) is narrower than the
      // kernel's generic `(ctx: object) => Promise<number>` wasiRunner
      // signature — the kernel deliberately has no dependency on wasi-
      // specific ctx shapes, but the ctx it actually builds in spawn()
      // always satisfies WasiCtx at runtime.
      kernel.setWasiRunner!(
        makeWorkerBinRunner({
          packages,
          asyncVfs,
          net: getSharedNetProvider().backend,
          caBundle,
        }) as (ctx: object) => Promise<number>,
      );
      // Desktop verbs (`open`, `quit`) are kernel JS builtins from the shared
      // host-command registry — resolved by exec.js's normal kernel.spawn
      // path, not shell intrinsics (#106 item 5).
      const hostNames = installHostCommands(
        kernel as unknown as { register: (name: string, fn: Function) => void },
        desktop,
      );
      // Interactive SSH client (Go x/crypto/ssh wasm over vnet.hostConnect).
      kernel.register!("ssh", (ctx: object) => runSsh(ctx as Parameters<typeof runSsh>[0]));
      // `ping` — vnet ICMP / YoreNet-overlay ICMPv6 (sdk/lib/sh/internal/commands/ping-command.ts). The kernel
      // ctx carries the process abort signal, so ^C ends the echo loop.
      kernel.register!("ping", (ctx: object) => runPing(ctx as Parameters<typeof runPing>[0]));
      // `ifconfig` — read-only interface report (sdk/lib/sh/internal/commands/ifconfig-command.ts).
      kernel.register!("ifconfig", (ctx: object) =>
        runIfconfig(ctx as Parameters<typeof runIfconfig>[0]),
      );
      return packages.flatMap((pkg) => pkg.applets).concat(hostNames, ["ssh", "ping", "ifconfig"]);
    });
  }
  return installed;
}

/**
 * Open a shell session. Returns the byte-duplex the renderer wires to.
 * @param {{ winsize?: { cols: number, rows: number }, cwd?: string }} [opts]
 */
export async function openSession(
  opts: {
    winsize?: { cols: number; rows: number };
    cwd?: string;
    env?: Record<string, string>;
  } = {},
) {
  const kernel = getKernel();
  const adapter = createVfsAdapter(vfs);
  const applets = await ensureBins(kernel, adapter.sync);

  const input = kernel.pipe!();
  const output = kernel.pipe!();
  const shell = await createShell({
    input,
    output,
    // Both the shared kernel and the VFS exec-hook are real, fully-formed
    // implementations at runtime (createKernel always implements pipe/spawn/
    // openDev; execHook's write always resolves) — their declared TS shapes
    // are just looser (optional/wider) than createShell's ExecCtx-derived
    // params. Neither bootstrap.ts nor vfs-adapter.ts is worth tightening
    // just for this call site.
    kernel: kernel as unknown as Parameters<typeof createShell>[0]["kernel"],
    vfs: adapter.execHook as unknown as Parameters<typeof createShell>[0]["vfs"],
    env: { HOME: "/Home", USER: "user", ...opts.env },
    cwd: opts.cwd || "/Home",
    winsize: opts.winsize ?? { cols: 80, rows: 24 },
    isExternal: (n: string) => applets.includes(n) || Boolean(kernel.hasBuiltin?.(n)),
    commandNames: applets,
    history: [],
  });

  return {
    write: (bytes: Uint8Array) => input.write(bytes),
    onData: (cb: (bytes: Uint8Array) => void) => output.onData(cb),
    resize: (cols: number, rows: number) => shell.resize(cols, rows),
    kill: () => shell.stop(),
    shell,
  };
}
