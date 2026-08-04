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
import { registerVmName } from "../../../vnet/vm-names.ts";
import { TINYEMU_PROFILES, type TinyEmuConfig } from "./tinyemu-catalog.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createNinePBridge } from "./v86-9p-bridge.ts";
import { createActivityEmitter } from "./device-activity.ts";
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
interface Worker9pRequestMsg {
  type: "9p-request";
  id: number;
  bytes: Uint8Array;
}
interface WorkerDiskActivityMsg {
  type: "disk-activity";
  kind: "hdd" | "cdrom" | "floppy";
  id?: string;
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
interface WorkerSaveDiskMsg {
  type: "save-disk-result";
  id: number;
  buf?: ArrayBuffer;
  error?: string;
}
type WorkerMsg =
  | WorkerConsoleMsg
  | WorkerNetSendMsg
  | Worker9pRequestMsg
  | WorkerDiskActivityMsg
  | WorkerReadyMsg
  | WorkerErrorMsg
  | WorkerLogMsg
  | WorkerSaveDiskMsg;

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
  async boot(container: unknown, profile, _savedState, onProgress, diskOverlay): Promise<VmHandle> {
    const config = profile.config as unknown as TinyEmuConfig;
    const host = container as HTMLElement;

    // Native virtio-9p pc-VFS bridge (#658): raw 9P T-messages from the
    // engine's proxy device round-trip to pc's SHARED 9P server — the same
    // cid-isolated instance behind the TCP :564 export and the v86/qemu
    // virtio-9p mounts (js/guest-services.ts). Resolve the server BEFORE the
    // worker exists so the message handler below never races the import.
    // Lazy import: guest-services pulls the VFS, which a non-9p boot never
    // needs (mirrors v86.ts).
    let ninepBridge: ReturnType<typeof createNinePBridge> | null = null;
    let makeNinepBridge: ((postReply: (id: number, bytes: Uint8Array) => void) => void) | null =
      null;
    if (config.pcVfs9p) {
      const { getNinePServer, allocCid } = await import("../../../guest-services.ts");
      makeNinepBridge = (postReply) => {
        ninepBridge = createNinePBridge({ server: getNinePServer(), cid: allocCid(), postReply });
      };
    }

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

    // VirtualBox-style status-bar LEDs — NIC, rootfs block IO, and 9p share.
    const activity = createActivityEmitter();
    // vnet bridge (profiles with `net: true`): the emulated NIC lives in the
    // worker, so guest→host frames arrive as "net-send" and host→guest frames
    // go back as "net-recv" — the exact v86/qemu shape, so the shared bridge +
    // tcpip stream helper are reused unchanged. Both directions pulse the LED.
    const postToWorker = { postMessage: (msg: unknown) => worker.postMessage(msg) };
    const netBridge = config.net
      ? createNetBridge(postToWorker, () => activity.pulse("network"))
      : null;
    // The 9P reply path: R-message frames go back to the worker, which
    // heap-copies them into the engine and completes the virtio desc.
    makeNinepBridge?.((id, bytes) =>
      worker.postMessage({ type: "9p-reply", id, bytes }, [bytes.buffer]),
    );

    let bootResolve!: () => void;
    let bootReject!: (err: Error) => void;
    const booted = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });
    const pendingDiskSaves = new Map<number, (v: WorkerSaveDiskMsg) => void>();
    let diskSaveSeq = 0;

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
        case "disk-activity":
          activity.pulse(m.kind, m.id);
          break;
        case "9p-request":
          // A raw 9P T-message from the guest's yorevfs mount (#658) — feed it
          // to the shared server; the bridge posts the R-message back. Pulse
          // the yorevfs LED (independent of rootfs via device id).
          activity.pulse("hdd", "yorevfs");
          ninepBridge?.handleRequest(m.id, m.bytes);
          break;
        case "save-disk-result": {
          const resolve = pendingDiskSaves.get(m.id);
          if (resolve) {
            pendingDiskSaves.delete(m.id);
            resolve(m);
          }
          break;
        }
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
    let diskOverlayBuf: ArrayBuffer | null = null;
    const transfer: Transferable[] = [];
    if (diskOverlay && diskOverlay.size > 0) {
      diskOverlayBuf = await diskOverlay.arrayBuffer();
      transfer.push(diskOverlayBuf);
    }
    worker.postMessage(
      {
        type: "boot",
        bios: ENGINE_BIOS,
        kernel: ENGINE_KERNEL,
        root: ENGINE_ROOT,
        ramMB: config.ramMB,
        cmdline: config.cmdline,
        net: !!config.net,
        fs9p: !!config.pcVfs9p,
        cols: term.cols,
        rows: term.rows,
        diskOverlay: diskOverlayBuf,
      },
      transfer,
    );

    await booted;

    // ── vnet: bridge the guest NIC onto the virtual LAN (qemu.ts's shape) ────
    // Bring the LAN up transiently (persist:false) so a VM boot never clobbers
    // the user's saved TCP/IP preference. Best-effort: a vnet failure degrades
    // to "no network", never a boot failure.
    let netPort: { id: string; detach(): void } | null = null;
    let netMac: string | null = null;
    let unregisterVmDns: (() => void) | null = null;
    if (netBridge) {
      try {
        const stream = createV86NetworkStream(netBridge.netShim);
        if (!vnet.isEnabled()) await vnet.enable({ persist: false });
        netMac = nextMac();
        netPort = vnet.addPort(stream, { mac: netMac });
        // VM DNS label (plan L6): <label>.<host>-<key>.<zone> resolves to this
        // guest's learned address; unregistered at destroy().
        unregisterVmDns = registerVmName(profile.name, { portId: netPort.id });
      } catch (e) {
        console.warn("[machines] tinyemu vnet attach failed — guest will have no network:", e);
      }
    }

    let destroyed = false;
    return {
      // The rootfs is a virtio-block device (/dev/vda); a virtio NIC when the
      // profile enables networking; the yorevfs virtio-9p share when enabled.
      devices: [
        { kind: "hdd" as const, id: "root", label: "rootfs (virtio-block)" },
        ...(config.pcVfs9p
          ? [{ kind: "hdd" as const, id: "yorevfs", label: "Yore files (virtio-9p)" }]
          : []),
        ...(config.net ? [{ kind: "network" as const }] : []),
      ],
      // vnet attachment for the manager's per-VM Network section (plan L9).
      net: netPort && netMac ? { portId: netPort.id, mac: netMac } : null,
      onActivity: (cb) => activity.onActivity(cb),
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
          fs9p: !!config.pcVfs9p,
        });
      },
      // No RAM snapshot — only the rootfs COW overlay persists (saveDisk).
      // Empty Blob (not a rejection): the manager's power-off handler skips
      // destroy() if saveState throws, which would leak the worker.
      async saveState(): Promise<Blob> {
        return new Blob([]);
      },
      async saveDisk(): Promise<Blob> {
        const id = ++diskSaveSeq;
        const result = await new Promise<WorkerSaveDiskMsg>((resolve) => {
          pendingDiskSaves.set(id, resolve);
          worker.postMessage({ type: "save-disk", id });
        });
        if (result.error) throw new Error(result.error);
        if (!result.buf || result.buf.byteLength === 0) return new Blob([]);
        return new Blob([result.buf]);
      },
      async destroy(): Promise<void> {
        if (destroyed) return;
        destroyed = true;
        ninepBridge?.close(); // late 9P server replies drop, don't post to a dead worker
        unregisterVmDns?.();
        netPort?.detach();
        ro.disconnect();
        worker.terminate();
        term.dispose();
        mount.remove();
      },
    };
  },
};
