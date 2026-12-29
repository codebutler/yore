import { promiseFrom } from "../../../sdk/std/promise.ts";
// tinyemu.ts — TinyEMU (RISC-V) backend. A lightweight system emulator (the
// engine behind JSLinux), vendored at vendor/tinyemu/ and added to benchmark a
// tiny RISC-V emulator head-to-head against the qemu-wasm riscv64 target (#645):
// ~100 KB engine vs ~11 MB, sub-second boot vs several seconds.
//
// Unlike v86/minivmac/qemu (framebuffer canvases), TinyEMU's RISC-V machine is a
// TEXT console (console=hvc0) — so this backend mounts an xterm.js terminal into
// the VM window's screen host and bridges the guest's virtio-console to it. The
// emulator itself runs in tinyemu-worker.ts (the workers rule); this adapter
// owns only the retained terminal capability + worker wiring. The renderer
// privately realizes xterm.js.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. App code speaks only TerminalSurface's byte/geometry
// vocabulary; the vendored DOM-owning terminal stays below the renderer.

import { createV86NetworkStream } from "../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../sdk/system/vnet.ts";
import { registerVmName } from "../../../sdk/system/vnet/guests.ts";
import { TINYEMU_PROFILES, type TinyEmuConfig } from "./tinyemu-catalog.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createNinePBridge } from "./v86-9p-bridge.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { unlessAborted } from "./backend-lifetime.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import { TerminalSurface, rgbColor as rgb } from "../../../sdk/gui/toolkit.ts";
import type { Backend, Profile, VmHandle } from "./backend-types.ts";

// Guest NIC MAC allocation on the shared vnet bridge — a module-level counter
// so two running TinyEMU VMs never collide (mirrors qemu.ts's nextMacByte).
let nextMacByte = 0x40;
function nextMac(): string {
  const n = nextMacByte++ & 0xff;
  return `02:00:00:00:00:${n.toString(16).padStart(2, "0")}`;
}

// ── Vendor asset URLs (fully-qualified so they resolve under the /pc/ base
// path AND from inside the worker). Four `../` from apps/machines/backends/
// reaches the repo root, where vendor/ lives. ─────────────────────────────
const vend = (name: string) => new URL(`../../../vendor/tinyemu/${name}`, import.meta.url).href;
const ENGINE_BIOS = vend("bbl64.bin");
const ENGINE_KERNEL = vend("kernel-riscv64.bin");
const ENGINE_ROOT = vend("root-riscv64.bin");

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

export const tinyemuBackend: Backend = {
  id: "tinyemu",
  label: "TinyEMU (RISC-V)",
  // TinyEMU runs entirely in its own worker (no shared emscripten classic-glue
  // globals) — several instances can coexist.
  exclusive: false,
  catalog(): Profile[] {
    return TINYEMU_PROFILES;
  },
  async boot(
    container: Box,
    profile,
    _savedState,
    onProgress,
    diskOverlay,
    _nvram,
    _vmId,
    signal,
  ): Promise<VmHandle> {
    const config = profile.config as unknown as TinyEmuConfig;

    // Native virtio-9p pc-VFS bridge (#658): raw 9P T-messages from the
    // engine's proxy device round-trip to pc's SHARED 9P server — the same
    // cid-isolated instance behind the TCP :564 export and the v86/qemu
    // virtio-9p mounts (sdk/system/vnet/guest-services.ts). Resolve the server BEFORE the
    // worker exists so the message handler below never races the import.
    // Lazy import: guest-services pulls the VFS, which a non-9p boot never
    // needs (mirrors v86.ts).
    let ninepBridge: ReturnType<typeof createNinePBridge> | null = null;
    let makeNinepBridge: ((postReply: (id: number, bytes: Uint8Array) => void) => void) | null =
      null;
    if (config.pcVfs9p) {
      const { getNinePServer, allocCid } =
        await import("../../../sdk/system/vnet/guest-services.ts");
      makeNinepBridge = (postReply) => {
        ninepBridge = createNinePBridge({ server: getNinePServer(), cid: allocCid(), postReply });
      };
    }

    // Fill the screen host with a retained byte-duplex terminal. The guest
    // already emits CRLF, so xterm's convertEol stays off.
    const terminal = new TerminalSurface({
      fontSize: 14,
      cursorBlink: true,
      convertEol: false,
      scrollback: 2000,
    })
      .absolute()
      .inset(0)
      .background(rgb(0, 0, 0))
      .p(4)
      .boxBorder();
    // The console opens once the monospace face has loaded (its cell grid is
    // measured from it), so the guest's initial winsize comes from onReady.
    const ready = new Promise<{ cols: number; rows: number }>((resolve, reject) => {
      terminal.onReady(resolve).onError((message) => {
        reject(new Error(message));
      });
    });
    container.child(terminal);
    terminal.focusTerminal();
    const initialSize = await unlessAborted(signal, ready);

    const worker = new Worker(new URL("./tinyemu-worker.ts", import.meta.url), { type: "module" });

    // VirtualBox-style status-bar LEDs — NIC, rootfs block IO, and 9p share.
    const activity = createActivityEmitter();
    // vnet bridge (profiles with `net: true`): the emulated NIC lives in the
    // worker, so guest→host frames arrive as "net-send" and host→guest frames
    // go back as "net-recv" — the exact v86/qemu shape, so the shared bridge +
    // tcpip stream helper are reused unchanged. Both directions pulse the LED.
    const postToWorker = {
      postMessage: (msg: unknown) => {
        worker.postMessage(msg);
      },
    };
    const netBridge = config.net
      ? createNetBridge(postToWorker, () => {
          activity.pulse("network");
        })
      : null;
    // The 9P reply path: R-message frames go back to the worker, which
    // heap-copies them into the engine and completes the virtio desc.
    makeNinepBridge?.((id, bytes) => {
      worker.postMessage({ type: "9p-reply", id, bytes }, [bytes.buffer]);
    });

    const release = () => {
      ninepBridge?.close(); // late 9P server replies drop, don't post to a dead worker
      worker.terminate();
    };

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
          terminal.write(m.bytes);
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
          ninepBridge?.handleRequest(m.id, m.bytes).catch((error: unknown) => {
            console.warn("[tinyemu worker] 9p reply failed:", error);
          });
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
    worker.onerror = (ev) => {
      bootReject(new Error(ev.message || "tinyemu worker crashed"));
    };

    // Keystrokes → the guest tty.
    terminal.onData((bytes) => {
      worker.postMessage({ type: "input", bytes }, [bytes.buffer]);
    });
    // xterm reflows → tell the guest the new tty winsize.
    terminal.onTerminalResize(({ cols, rows }) => {
      worker.postMessage({ type: "resize", cols, rows });
    });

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
        cols: initialSize.cols,
        rows: initialSize.rows,
        diskOverlay: diskOverlayBuf,
      },
      transfer,
    );

    try {
      await unlessAborted(signal, booted);
    } catch (error) {
      release();
      throw error;
    }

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
        if (!vnet.isEnabled()) await unlessAborted(signal, vnet.enable({ persist: false }));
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
      onActivity: (cb) => {
        activity.onActivity(cb);
      },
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
      saveState(): Promise<Blob> {
        return promiseFrom(() => {
          return new Blob([]);
        });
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
      destroy(): Promise<void> {
        return promiseFrom(() => {
          if (destroyed) return;
          destroyed = true;
          unregisterVmDns?.();
          netPort?.detach();
          release();
          terminal.dispose();
        });
      },
    };
  },
};
