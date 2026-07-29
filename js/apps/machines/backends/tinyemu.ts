// tinyemu.ts — TinyEMU (RISC-V) backend. A lightweight system emulator (the
// engine behind JSLinux), vendored at vendor/tinyemu/ and added to benchmark a
// tiny RISC-V emulator head-to-head against the qemu-wasm riscv64 target (#645):
// ~100 KB engine vs ~11 MB, sub-second boot vs several seconds.
//
// Unlike v86/minivmac/qemu (framebuffer canvases), TinyEMU's RISC-V machine is a
// TEXT console (console=hvc0) — so this backend mounts an xterm.js terminal into
// the VM window's screen host and bridges the guest's virtio-console to it. The
// emulator itself runs in tinyemu-worker.ts (the workers rule); this adapter
// owns only the terminal DOM + the worker wiring.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. The
// vendored xterm.js bundle ships no types, so its two constructors are cast once
// at the import seam to the structural shape this file uses (same posture as
// terminal/renderer-xterm.ts).

import {
  Terminal as TerminalCtorUntyped,
  FitAddon as FitAddonCtorUntyped,
} from "../../../../vendor/xterm/xterm.mjs";
import { createV86NetworkStream } from "../../../../vendor/tcpip/tcpip.mjs";
import { importCss } from "../../../css-import.ts";
import * as vnet from "../../../vnet/index.ts";
import { TINYEMU_PROFILES, type TinyEmuConfig } from "./tinyemu-catalog.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import type { Backend, Profile, VmHandle } from "./backend-types.ts";

// Guest NIC MAC allocation on the shared vnet bridge — a module-level counter
// so two running TinyEMU VMs never collide (mirrors qemu.ts's nextMacByte).
let nextMacByte = 0x40;
function nextMac(): string {
  const n = nextMacByte++ & 0xff;
  return `02:00:00:00:00:${n.toString(16).padStart(2, "0")}`;
}

// ── Vendor asset URLs (fully-qualified so they resolve under the /pc/ base
// path AND from inside the worker). Four `../` from js/apps/machines/backends/
// reaches the repo root, where vendor/ lives. ─────────────────────────────
const vend = (name: string) => new URL(`../../../../vendor/tinyemu/${name}`, import.meta.url).href;
const ENGINE_BIOS = vend("bbl64.bin");
const ENGINE_KERNEL = vend("kernel-riscv64.bin");
const ENGINE_ROOT = vend("root-riscv64.bin");

// ── xterm.css must be adopted into the VM window's shadow root (the terminal
// DOM lives there; without it the off-screen measurement row renders as visible
// garbage). Once per root, WeakSet-guarded — mirrors terminal-window.ts. ─────
const xtermSheet = importCss(
  import.meta.url,
  "../../../../vendor/xterm/xterm.css",
) as Promise<CSSStyleSheet>;
const xtermCssRoots = new WeakSet<Node>();
function ensureXtermCss(el: HTMLElement): void {
  const rootNode = el.getRootNode() as ShadowRoot | Document | null;
  if (!rootNode || xtermCssRoots.has(rootNode)) return;
  xtermCssRoots.add(rootNode);
  xtermSheet
    .then((sheet) => {
      if (!rootNode.adoptedStyleSheets.includes(sheet)) {
        rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
      }
    })
    .catch(() => {});
}

// ── Vendor seam: xterm.js constructors cast once to the structural shape this
// file relies on. ──────────────────────────────────────────────────────────
interface XtermTerminal {
  cols: number;
  rows: number;
  loadAddon(addon: XtermFitAddon): void;
  open(el: HTMLElement): void;
  write(bytes: Uint8Array): void;
  onData(cb: (s: string) => void): void;
  onResize(cb: (e: { cols: number; rows: number }) => void): void;
  focus(): void;
  dispose(): void;
}
interface XtermFitAddon {
  fit(): void;
}
interface XtermTerminalCtor {
  new (opts: {
    fontFamily: string;
    fontSize: number;
    cursorBlink: boolean;
    convertEol: boolean;
    scrollback: number;
  }): XtermTerminal;
}
interface XtermFitAddonCtor {
  new (): XtermFitAddon;
}
const Terminal = TerminalCtorUntyped as unknown as XtermTerminalCtor;
const FitAddon = FitAddonCtorUntyped as unknown as XtermFitAddonCtor;

// ── Worker message shapes. ──────────────────────────────────────────────────
interface WorkerConsoleMsg {
  type: "console";
  bytes: Uint8Array;
}
interface WorkerNetSendMsg {
  type: "net-send";
  frame: Uint8Array;
}
interface WorkerReadyMsg {
  type: "ready";
}
interface WorkerErrorMsg {
  type: "error";
  message: string;
}
interface WorkerLogMsg {
  type: "log";
  message: string;
}
type WorkerMsg =
  | WorkerConsoleMsg
  | WorkerNetSendMsg
  | WorkerReadyMsg
  | WorkerErrorMsg
  | WorkerLogMsg;

const enc = new TextEncoder();

export const tinyemuBackend: Backend = {
  id: "tinyemu",
  label: "TinyEMU (RISC-V)",
  // TinyEMU runs entirely in its own worker (no shared emscripten classic-glue
  // globals) — several instances can coexist.
  exclusive: false,
  catalog(): Profile[] {
    return TINYEMU_PROFILES;
  },
  async boot(container: unknown, profile, _savedState, onProgress): Promise<VmHandle> {
    const config = profile.config as unknown as TinyEmuConfig;
    const host = container as HTMLElement;

    // Mount surface: fill the screen host with a dark terminal panel.
    ensureXtermCss(host);
    const mount = document.createElement("div");
    Object.assign(mount.style, {
      position: "absolute",
      inset: "0",
      background: "#000",
      padding: "4px",
      boxSizing: "border-box",
    });
    host.appendChild(mount);

    const term = new Terminal({
      fontFamily: "'VT323', monospace",
      fontSize: 16,
      cursorBlink: true,
      convertEol: false, // the guest tty already emits CRLF
      scrollback: 2000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(mount);
    const safeFit = () => {
      try {
        fit.fit();
      } catch {
        /* not laid out yet */
      }
    };
    safeFit();
    term.focus();

    const worker = new Worker(new URL("./tinyemu-worker.ts", import.meta.url), { type: "module" });

    // vnet bridge (profiles with `net: true`): the emulated NIC lives in the
    // worker, so guest→host frames arrive as "net-send" and host→guest frames
    // go back as "net-recv" — the exact v86/qemu shape, so the shared bridge +
    // tcpip stream helper are reused unchanged.
    const postToWorker = { postMessage: (msg: unknown) => worker.postMessage(msg) };
    const netBridge = config.net ? createNetBridge(postToWorker) : null;

    let bootResolve!: () => void;
    let bootReject!: (err: Error) => void;
    const booted = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });

    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as WorkerMsg;
      switch (m.type) {
        case "ready":
          onProgress?.({ loaded: 0, done: true });
          bootResolve();
          break;
        case "console":
          term.write(m.bytes);
          break;
        case "net-send":
          netBridge?.deliver(m.frame);
          break;
        case "error":
          bootReject(new Error(m.message));
          break;
        case "log":
          console.warn("[tinyemu worker]", m.message);
          break;
      }
    };
    worker.onerror = (ev) => bootReject(new Error(ev.message || "tinyemu worker crashed"));

    // Keystrokes → the guest tty.
    term.onData((s: string) => {
      const bytes = enc.encode(s);
      worker.postMessage({ type: "input", bytes }, [bytes.buffer]);
    });
    // xterm reflows → tell the guest the new tty winsize.
    term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
      worker.postMessage({ type: "resize", cols, rows });
    });
    // Re-fit on window resize.
    const ro = new ResizeObserver(() => safeFit());
    ro.observe(mount);

    onProgress?.({ loaded: 0, fileName: "riscv64 guest" });
    worker.postMessage({
      type: "boot",
      bios: ENGINE_BIOS,
      kernel: ENGINE_KERNEL,
      root: ENGINE_ROOT,
      ramMB: config.ramMB,
      cmdline: config.cmdline,
      net: !!config.net,
      cols: term.cols,
      rows: term.rows,
    });

    await booted;

    // ── vnet: bridge the guest NIC onto the virtual LAN (qemu.ts's shape) ────
    // Bring the LAN up transiently (persist:false) so a VM boot never clobbers
    // the user's saved TCP/IP preference. Best-effort: a vnet failure degrades
    // to "no network", never a boot failure.
    let netPort: { id: string; detach(): void } | null = null;
    if (netBridge) {
      try {
        const stream = createV86NetworkStream(netBridge.netShim);
        if (!vnet.isEnabled()) await vnet.enable({ persist: false });
        netPort = vnet.addPort(stream, { mac: nextMac() });
      } catch (e) {
        console.warn("[machines] tinyemu vnet attach failed — guest will have no network:", e);
      }
    }

    let destroyed = false;
    return {
      // The rootfs is a virtio-block device (/dev/vda); a virtio NIC when the
      // profile enables networking.
      devices: config.net ? [{ kind: "hdd" }, { kind: "network" }] : [{ kind: "hdd" }],
      pause() {
        worker.postMessage({ type: "pause" });
      },
      resume() {
        worker.postMessage({ type: "resume" });
      },
      reset() {
        worker.postMessage({
          type: "reset",
          ramMB: config.ramMB,
          cmdline: config.cmdline,
          net: !!config.net,
        });
      },
      // TinyEMU has no VM snapshot mechanism, so there's nothing to persist.
      // Return an empty Blob (NOT a rejection — the manager's power-off handler
      // skips destroy() if saveState throws, which would leak the worker) and
      // ignore any savedState in boot() → reopening cold-boots. The rootfs is
      // copy-on-write in RAM anyway, so guest changes are always ephemeral.
      async saveState(): Promise<Blob> {
        return new Blob([]);
      },
      async destroy(): Promise<void> {
        if (destroyed) return;
        destroyed = true;
        netPort?.detach();
        ro.disconnect();
        worker.terminate();
        term.dispose();
        mount.remove();
      },
    };
  },
};
