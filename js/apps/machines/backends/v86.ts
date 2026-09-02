// v86.ts — the v86 (x86) backend, running OFF the main thread.
//
// The emulator core + VGA compositing live in a classic Web Worker
// (`v86-worker.js`); this host module only owns the on-screen <canvas>, blits
// the ImageBitmap frames the worker ships, captures pointer/keyboard, and
// proxies lifecycle (pause/resume/reset/save/destroy) over postMessage. Moving
// the x86 emulation off the main thread keeps the desktop responsive while a
// guest is busy (issue #280). Unlike the SDL engines' worker harness, v86's
// worker is event-driven (not parked in Atomics.wait), so save-state is a plain
// postMessage round-trip — no SharedArrayBuffer needed.
//
// The engine + BIOS are vendored under vendor/v86/; OS disk images stream at
// boot from the v86 image hosts (Access-Control-Allow-Origin: *), the
// documented remote-content exception. v86 is plain JS+wasm so it does NOT use
// emscripten-slot: exclusive = false (multiple VMs may run at once).
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The on-screen canvas is `sdk/platform/engine-host.ts`'s
// `createBlitCanvas()` — a plain, never-transferred 2D canvas sized through
// content ATTRIBUTES (not the GUI Canvas Widget, which pins
// the element's intrinsic size at `transferControlToOffscreen()` time — wrong
// here, since `screen-host.ts`'s `fitWindowToGuest` re-fits the yore-window by
// watching those same attributes with a `MutationObserver` on every guest
// resolution change). Pointer lock goes through `sdk/platform/pointer-lock.ts`;
// keyboard through the module-level `onGlobalKeys` (mirrors the original's
// unconditional `window` keydown/keyup listener, internally gated on
// `isActive()` exactly as before).

import { V86_PROFILES } from "./v86-catalog.ts";
import { getInstalledImage, v86StreamedAssets } from "../image-store.ts";
import { createKeyTranslator } from "./v86-keymap.ts";
import { mouseDbg } from "./mouse-debug.ts";
import { v86AbsPayload } from "./v86-abs-pointer.ts";
import { mountGuestScreen } from "./screen.ts";
import type { Box } from "../../../../sdk/gui/toolkit.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createSerialBridge, createVirtioSerialBridge } from "./v86-serial-bridge.ts";
import { createNinePBridge } from "./v86-9p-bridge.ts";
import { createAudioBridge } from "./v86-audio-bridge.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { VsockMux } from "./vsock-mux.ts";
import { createV86NetworkStream } from "../../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../vnet/index.ts";
import { registerVmName } from "../../../vnet/vm-names.ts";
import { createAsyncOperationQueue } from "../media-ops.ts";
import { createBlitCanvas } from "../../../../sdk/platform/engine-host.ts";
import { pointerLock } from "../../../../sdk/platform/pointer-lock.ts";
import {
  onGlobalKeys,
  onGlobalPointerStream,
  onElementPointerStream,
  onElementWheel,
  type Dispose,
  type KeySample,
  type PointerSample,
  type WheelSample,
} from "../../../../sdk/platform/dom.ts";
import type {
  Backend,
  ImageAsset,
  MachineDevice,
  Profile,
  SettingsField,
  VmHandle,
} from "./backend-types.ts";
import { packFromV86State, unpackToV86State } from "../disk-overlay.ts";

// Distinct tap-port MAC per booted v86 guest, in the project's
// 52:54:00:cb:00:NN range (the Linux guest owns :02). Incremented per boot so
// two running VMs never collide on the bridge. Module-level on purpose: it's a
// shared allocation counter for the backend, like vnet's own nextPortId.
let nextMacByte = 0x10;
function nextPortMac(): string {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:00:${n.toString(16).padStart(2, "0")}`;
}

const MB = 1024 * 1024;
// The standard menus offered in the Settings dialog. v86 takes any byte
// count, so these are just sensible powers-of-two spans; the profile's own
// default is spliced in below if a catalog entry uses a non-listed value.
const MEMORY_CHOICES = [32, 64, 128, 256, 512, 1024, 2048].map((n) => n * MB);
const VGA_MEMORY_CHOICES = [1, 2, 4, 8, 16, 32].map((n) => n * MB);

// Boot device priority. No v86 catalog entry sets `boot_order`; the emulator
// derives one at boot from the primary disk — libv86: `fda ? 0x321 : hda ?
// 0x312 : 0x123` (each nibble is a device: 1=Floppy, 2=Hard Disk, 3=CD-ROM,
// read low-nibble-first). The three presets ARE those exact derived orders, so
// overriding just repoints among v86's own defaults rather than inventing a
// raw value the emulator would never otherwise pick.
const BOOT_ORDER_OPTIONS = [
  { value: 0x321, label: "Floppy, Hard Disk, CD-ROM" },
  { value: 0x312, label: "Hard Disk, Floppy, CD-ROM" },
  { value: 0x123, label: "CD-ROM, Hard Disk, Floppy" },
];

// The v86-native config knobs this backend reads/writes. Profile.config is
// backend-private per backend-types.ts's contract — narrowed here at the one
// place v86.ts interprets its own config.
interface V86Config {
  memory_size?: number;
  vga_memory_size?: number;
  boot_order?: number;
  acpi?: boolean;
  fda?: unknown;
  hda?: unknown;
  pc_vfs_9p?: boolean;
  // pc VFS as an ADDITIONAL virtio-9p device (#643), for a guest that already
  // roots on its own 9p fs. `true` uses the default "yorevfs" mount tag.
  pc_vfs_9p_extra?: boolean | { mount_tag?: string };
  // Multiport virtio-serial with a named org.qemu.guest_agent.0 port (#642).
  virtio_serial?: boolean;
  // #708: expose /Ctl over virtio-vsock (host↔guest desktop-control socket,
  // NIC-independent). Needs the patched libv86's VirtioVsock device + a guest
  // kernel with CONFIG_VIRTIO_VSOCKETS (buildroot68 has it).
  ctlVsock?: boolean;
  [key: string]: unknown;
}

/** v86's derived default boot order when config sets none (libv86 fill_cmos). */
function defaultBootOrder(c: V86Config): number {
  if (c.fda) return 0x321;
  if (c.hda) return 0x312;
  return 0x123;
}

/** Ascending choice list guaranteed to contain the profile's default. */
function withDefault(choices: number[], def: number): number[] {
  if (choices.includes(def)) return choices;
  return [...choices, def].sort((a, b) => a - b);
}

// Vendored asset URLs resolved against THIS module (so they're correct whatever
// the document base / pr-preview subpath), passed to the worker which fetches
// them. The worker imports libv86 via importScripts(libv86Url).
const libv86Url = new URL("../../../../vendor/v86/libv86.js", import.meta.url).href;
const wasmPath = new URL("../../../../vendor/v86/v86.wasm", import.meta.url).href;
const biosUrl = new URL("../../../../vendor/v86/bios/seabios.bin", import.meta.url).href;
const vgaBiosUrl = new URL("../../../../vendor/v86/bios/vgabios.bin", import.meta.url).href;

// ── The worker↔host postMessage protocol (v86-worker.js stays plain .js;
// typed here at the usage site per the workers-rule convention) ────────────
interface SaveResult {
  type: "save-result";
  id: number;
  buf?: ArrayBuffer;
  error?: string;
}
interface SaveDiskResult {
  type: "save-disk-result";
  id: number;
  state?: unknown;
  error?: string;
}
interface MediaResult {
  type: "media-result";
  id: number;
  error?: string;
}
type WorkerToHost =
  | { type: "ready" }
  | { type: "error"; message: string }
  | { type: "worker-log"; message: string }
  | {
      type: "download-progress";
      done?: boolean;
      loaded?: number;
      total?: number;
      fileName?: string;
    }
  | { type: "frame"; bitmap: ImageBitmap; resized?: boolean }
  | { type: "net-send"; frame: Uint8Array }
  | { type: "serial-out"; uart: number; data: Uint8Array }
  | { type: "vserial-out"; port: number; data: Uint8Array }
  | { type: "9p-request"; dev: number; id: number; bytes: Uint8Array }
  | { type: "disk-activity"; kind: "hdd" | "cdrom" | "floppy"; id?: string }
  | { type: "audio"; ev: string; data: unknown }
  | SaveDiskResult
  | { type: "vsock-out"; packet: Uint8Array }
  | { type: "mouse-abs-mode"; on: boolean }
  | MediaResult
  | SaveResult;

export const v86Backend: Backend = {
  id: "v86",
  label: "v86 (x86 PC)",
  exclusive: false,
  catalog(): Profile[] {
    return V86_PROFILES;
  },
  imageAssets(profile): ImageAsset[] {
    // The profile's part-streamed boot media (the copy.sh scheme) — the
    // manager pre-downloads these into the machines image store (#605); the
    // boot() below swaps each installed one to a local Blob-backed File.
    // Display name = the guest's name (…/winxp/.img etc. have no basename, so
    // the URL-derived imageName would show a bare ".img" in the download sheet).
    const streamed = v86StreamedAssets(profile.config as Record<string, unknown>);
    return streamed.map((m) => ({
      ...m.asset,
      name: streamed.length > 1 ? `${profile.name} (${m.kind})` : profile.name,
    }));
  },
  settingsFields(profile): SettingsField[] {
    // The v86-native config knobs safe to override per-VM. Keys are passed
    // through opaquely by the manager and merged over config at boot; each
    // field carries its own EFFECTIVE default (which only this backend knows —
    // memory/vga fall back to v86's own defaults, boot_order is derived from
    // the primary disk, acpi defaults to off). See backend-types.ts
    // "settingsFields".
    const c = profile.config as V86Config;
    const memDefault = c.memory_size ?? 64 * MB;
    const vgaDefault = c.vga_memory_size ?? 8 * MB;
    const bootDefault = c.boot_order ?? defaultBootOrder(c);
    return [
      {
        kind: "bytes",
        key: "memory_size",
        label: "Base Memory",
        default: memDefault,
        choices: withDefault(MEMORY_CHOICES, memDefault),
      },
      {
        kind: "bytes",
        key: "vga_memory_size",
        label: "Video Memory",
        default: vgaDefault,
        choices: withDefault(VGA_MEMORY_CHOICES, vgaDefault),
      },
      {
        kind: "choice",
        key: "boot_order",
        label: "Boot Order",
        default: bootDefault,
        options: BOOT_ORDER_OPTIONS,
      },
      {
        kind: "toggle",
        key: "acpi",
        label: "ACPI",
        default: Boolean(c.acpi),
      },
    ];
  },
  async boot(container: Box, profile, savedState, onProgress, diskOverlay): Promise<VmHandle> {
    const cv = createBlitCanvas();
    // Seed an initial size so fitWindowToGuest has dimensions before the first
    // frame; the worker reports the real resolution on the first ImageBitmap.
    let curW = 720;
    let curH = 400;
    cv.setSize(curW, curH);
    cv.el.setAttribute("tabindex", "0");
    const canvas = cv.el;
    const screen = mountGuestScreen(container, canvas, { width: curW, height: curH });
    const blit = cv.ctx();
    const pl = pointerLock(canvas);

    // The worker runs as a Blob URL (not the http-served script directly) so it
    // inherits THIS document's referrer policy — index.html's <meta
    // name="referrer" content="no-referrer">. That matters because the worker's
    // XHR loads OS images from i.copy.sh, whose CDN hotlink-guard 403s any
    // request carrying a Referer. An http(s)-URL worker takes its referrer
    // policy from the worker script's response headers (absent on GitHub
    // Pages), not the document — so it would leak a Referer and 403. A
    // same-origin Blob worker has no response of its own and inherits ours.
    const workerSrc = await (await fetch(new URL("./v86-worker.ts", import.meta.url))).text();
    const workerUrl = URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" }));
    const worker = new Worker(workerUrl);
    URL.revokeObjectURL(workerUrl);

    // Boot resolves when the worker constructs the emulator (or rejects on a
    // construction/import error).
    let bootResolve!: () => void;
    let bootReject!: (err: Error) => void;
    const booted = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });

    const pendingSaves = new Map<number, (v: SaveResult) => void>();
    const pendingDiskSaves = new Map<number, (v: SaveDiskResult) => void>();
    let saveSeq = 0;
    let diskSaveSeq = 0;
    const pendingMedia = new Map<number, (v: MediaResult) => void>();
    let mediaSeq = 0;
    const mediaOps = createAsyncOperationQueue();
    // createNetBridge/createSerialBridge (v86-net-bridge.js/v86-serial-bridge.js,
    // out of scope for this conversion) declare their `worker` param as a loose
    // `{ postMessage: (m, t?) => void }` shape via JSDoc — Worker's own
    // postMessage is overloaded (transfer-array vs. options-object forms),
    // which TS's structural check doesn't collapse onto that single-signature
    // shape. A thin same-shape wrapper satisfies both without a cast.
    const postToWorker = {
      postMessage: (m: unknown, t?: Transferable[]) =>
        t ? worker.postMessage(m, t) : worker.postMessage(m),
    };
    // VirtualBox-style status-bar LEDs — NIC + audio have real host-side
    // events today; disk/CD wait on a guest-IO seam.
    const activity = createActivityEmitter();
    // vnet bridge: the emulator's NIC lives in the worker, so guest→host frames
    // arrive as "net-send" messages and are fed in via netBridge.deliver(); the
    // shim it exposes is handed to createV86NetworkStream below. Both directions
    // pulse the network LED.
    const netBridge = createNetBridge(postToWorker, () => activity.pulse("network"));
    // Serial bridge for UART 1 (COM2 → guest /dev/ttyS1): the qemu-guest-agent
    // byte channel (#436), surfaced on the VmHandle as serial(uart). Always
    // present — it's the fallback transport even when virtio-serial is enabled.
    const serialBridge = createSerialBridge(postToWorker, 1);
    // Audio (#727): the worker mirrors the SB16/PC-speaker bus events here;
    // the bridge plays them on the shared AudioContext and drives the SB16's
    // pull-model DMA pump back through the worker. Always present — every x86
    // guest has at least the PIT speaker (console bell / DOS beeps).
    const audioBridge = createAudioBridge(postToWorker);
    // Multiport virtio-serial (#642): when the profile opts in, the guest-agent
    // channel rides a named `org.qemu.guest_agent.0` virtio-serial port instead,
    // so stock qemu-ga binds its canonical channel with no UART bridging. It's
    // preferred over COM2 by serial(1) below; COM2 remains the fallback.
    const config = profile.config as V86Config;
    const AGENT_PORT = 1;
    const vserialBridge = config.virtio_serial
      ? createVirtioSerialBridge(postToWorker, AGENT_PORT)
      : null;
    // vsock /Ctl (#708): the patched libv86's VirtioVsock pipes raw vsock
    // packets through the worker; the whole protocol runs here in VsockMux,
    // and serveCtlVsock binds the SAME desktop-control seams the TCP
    // transport uses — one behaviour, two transports (the qemu.ts shape).
    // Gated per profile: only guests whose kernel carries the vsock driver
    // set config.ctlVsock.
    const vsockMux = config.ctlVsock
      ? new VsockMux({
          send: (packet) => worker.postMessage({ type: "vsock-in", packet }, [packet.buffer]),
        })
      : null;
    let stopCtlVsock: (() => void) | null = null;
    if (vsockMux) {
      // Bind /Ctl asynchronously (the seams pull in the desktop app graph);
      // the guest can't connect until it's booted, well after this resolves.
      // The catch matters: a failed import here would otherwise silently leave
      // every guest connection answered with RST and nothing in the console.
      void Promise.all([
        import("../../../guest-ctl/vsock.ts"),
        import("../../../guest-services.ts"),
      ])
        .then(([{ serveCtlVsock }, { buildGuestCtlSeams }]) => {
          stopCtlVsock = serveCtlVsock(vsockMux, buildGuestCtlSeams());
        })
        .catch((e) => console.warn("[machines] v86 vsock /Ctl bind failed:", e));
    }
    // virtio-9p bridges keyed by device index (dev): 0 = the primary pc_vfs_9p
    // device, 1+ = each additional pc-VFS device (#643). Each gets its own cid
    // so fid namespaces never collide across devices/transports.
    const ninepBridges = new Map<number, ReturnType<typeof createNinePBridge>>();

    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as WorkerToHost;
      switch (m.type) {
        case "ready":
          bootResolve();
          break;
        case "error":
          bootReject(new Error(m.message));
          break;
        case "worker-log":
          console.warn("[v86 worker]", m.message);
          break;
        case "download-progress":
          // Boot asset-download progress → the optional BootProgress seam
          // (#428-A). Fires while boot images stream and once with done:true
          // when the guest has loaded — after boot() has already resolved, so
          // the host keeps this callback live (the manager renders it in the VM
          // status bar). Normalize v86's URL file_name to a basename.
          if (onProgress) {
            if (m.done) onProgress({ loaded: 0, done: true });
            else
              onProgress({
                loaded: m.loaded || 0,
                total: m.total,
                fileName: m.fileName ? m.fileName.split("/").pop() : undefined,
              });
          }
          break;
        case "frame": {
          const bmp = m.bitmap;
          if (m.resized && (curW !== bmp.width || curH !== bmp.height)) {
            // Setting the width/height ATTRIBUTES mutates them, which
            // fitWindowToGuest observes to re-fit the window on a guest
            // resolution change.
            curW = bmp.width;
            curH = bmp.height;
            cv.setSize(curW, curH);
            screen.setSize(curW, curH);
          }
          blit.drawImageBitmap(bmp, 0, 0);
          bmp.close();
          break;
        }
        case "net-send":
          netBridge.deliver(m.frame);
          break;
        case "serial-out":
          if (m.uart === serialBridge.uart) serialBridge.deliver(m.data);
          break;
        case "audio":
          // Mirrored SB16 / PC-speaker bus event (#727).
          activity.pulse("audio");
          audioBridge.deliver(m.ev, m.data);
          break;
        case "disk-activity":
          activity.pulse(m.kind, m.id);
          break;
        case "vsock-out":
          // Guest→host raw vsock packet → the /Ctl mux (#708).
          vsockMux?.deliver(m.packet);
          break;
        case "mouse-abs-mode":
          // Guest toggled VMware's vmmouse absolute protocol (#727) → switch the
          // host between pointer-lock capture and seamless 1:1 tracking. Defined
          // in the input-capture section below (this closure fires only on real
          // guest activation, long after boot() wires it).
          setAbsolutePointer(m.on);
          break;
        case "vserial-out":
          // Guest→host bytes on the named virtio-serial agent port (#642).
          if (vserialBridge && m.port === vserialBridge.port) vserialBridge.deliver(m.data);
          break;
        case "9p-request":
          // A raw 9P T-message from a guest virtio-9p device (#428-B / #643),
          // routed to the bridge for that device index. Pulse the matching
          // yorevfs LED (handle9p never emits bus 9p-*-end).
          activity.pulse("hdd", m.dev === 1 ? "yorevfs-extra" : "yorevfs");
          ninepBridges.get(m.dev)?.handleRequest(m.id, m.bytes);
          break;
        case "save-result": {
          const resolve = pendingSaves.get(m.id);
          if (resolve) {
            pendingSaves.delete(m.id);
            resolve(m);
          }
          break;
        }
        case "save-disk-result": {
          const resolve = pendingDiskSaves.get(m.id);
          if (resolve) {
            pendingDiskSaves.delete(m.id);
            resolve(m);
          }
          break;
        }
        case "media-result": {
          const resolve = pendingMedia.get(m.id);
          if (resolve) {
            pendingMedia.delete(m.id);
            resolve(m);
          }
          break;
        }
      }
    };

    // virtio-9p pc-VFS bridges (#428-B / #643): profiles opt in via
    // `pc_vfs_9p: true` (YoreFS as the guest's primary 9p device, tag
    // "host9p") and/or `pc_vfs_9p_extra` (an ADDITIONAL 9p device for a guest
    // that already roots on its own fs). Each device's frames are served by the
    // SAME shared 9P server as the TCP :564 export, but under its OWN cid from
    // the shared allocator (fid namespaces must never collide across devices or
    // transports). Lazy import (guest-services pulls the VFS, which a non-9p
    // boot shouldn't load), placed AFTER worker.onmessage is assigned so the
    // await can't open a gap where early worker messages are dropped.
    if (config.pc_vfs_9p || config.pc_vfs_9p_extra) {
      const { getNinePServer, allocCid } = await import("../../../guest-services.ts");
      const server = getNinePServer();
      const makeBridge = (dev: number) =>
        ninepBridges.set(
          dev,
          createNinePBridge({
            server,
            cid: allocCid(),
            postReply: (id: number, bytes: Uint8Array) =>
              worker.postMessage({ type: "9p-reply", id, bytes }, [bytes.buffer]),
          }),
        );
      if (config.pc_vfs_9p) makeBridge(0); // primary device
      if (config.pc_vfs_9p_extra) makeBridge(1); // additional device
    }

    const bootConfig: V86Config = { ...config };
    // Downloaded-image swap (#605): every part-streamed medium already in the
    // machines image store boots from the local bytes instead of the network.
    // v86's buffer resolver takes a File with `async: true` as a lazily-read
    // disk (FileReader on Blob slices — never materialized whole in memory),
    // so wrap the store's composite Blob in a File. Not installed (user
    // cancelled the download, or deleted the store) → the original url config
    // streams exactly as before.
    for (const { kind, asset } of v86StreamedAssets(bootConfig)) {
      try {
        const blob = await getInstalledImage(asset.url);
        if (blob) bootConfig[kind] = { buffer: new File([blob], asset.name), async: true };
      } catch (e) {
        console.warn(`[machines] image store read failed for ${asset.name} — streaming:`, e);
      }
    }
    // ArrayBuffers are transferred to the worker so restore is zero-copy.
    // diskOverlayState is structured-cloned (nested Uint8Arrays) — small.
    const transfer: ArrayBuffer[] = [];
    let savedBuf: ArrayBuffer | null = null;
    if (savedState) {
      savedBuf = await savedState.arrayBuffer();
      transfer.push(savedBuf);
    }
    let diskOverlayState: unknown = null;
    if (diskOverlay && diskOverlay.size > 0) {
      try {
        const bytes = new Uint8Array(await diskOverlay.arrayBuffer());
        diskOverlayState = unpackToV86State(bytes);
      } catch (e) {
        console.warn("[machines] v86 disk overlay ignored (bad CBHD):", e);
      }
    }
    worker.postMessage(
      {
        type: "init",
        libv86Url,
        wasmPath,
        biosUrl,
        vgaBiosUrl,
        width: 720,
        height: 400,
        config: bootConfig,
        savedState: savedBuf,
        diskOverlayState,
      },
      transfer,
    );

    await booted;

    async function requestMediaOp(
      type: "insert-cd" | "eject-cd",
      image?: ArrayBuffer,
    ): Promise<void> {
      const id = ++mediaSeq;
      const result = new Promise<MediaResult>((resolve) => {
        pendingMedia.set(id, resolve);
      });
      if (image) worker.postMessage({ type, id, data: image }, [image]);
      else worker.postMessage({ type, id });
      const m = await result;
      if (m.error) throw new Error(m.error);
    }

    // ── vnet: bridge the guest NIC (in the worker) onto the virtual LAN ──────
    // The emulator runs in the worker, so we hand createV86NetworkStream a tiny
    // host-side shim that proxies its two hooks over postMessage: guest→host
    // frames arrive as "net-send" (delivered through onNetSend), host→guest
    // frames go back as "net-recv". The guest leases an IP via DHCP and can
    // ping/be-pinged on 10.0.2.0/24. Bring the LAN up transiently
    // (persist:false) so a VM boot never clobbers the user's saved TCP/IP
    // enabled-preference (owned by the control panel). Best-effort: a vnet
    // failure degrades to "no network", it must never fail the boot.
    let netPort: { id: string; detach(): void } | null = null;
    let netMac: string | null = null;
    let unregisterVmDns: (() => void) | null = null;
    try {
      const stream = createV86NetworkStream(netBridge.netShim);
      if (!vnet.isEnabled()) await vnet.enable({ persist: false });
      netMac = nextPortMac();
      netPort = vnet.addPort(stream, { mac: netMac });
      // VM DNS label (plan L6): <label>.<host>-<key>.<zone> resolves to this
      // guest's learned address; unregistered at destroy().
      unregisterVmDns = registerVmName(profile.name, { portId: netPort.id });
    } catch (e) {
      console.warn("[machines] vnet attach failed — guest will have no network:", e);
    }

    // ── Input capture (host-side; forwarded to the worker) ──────────────────
    const translator = createKeyTranslator();
    let focused = false;
    const buttons = [false, false, false]; // left, middle, right

    // Pointer-lock state (sdk/platform/pointer-lock.ts — reads the lock off
    // the canvas's own shadow root, since the document-level
    // pointerLockElement RETARGETS to the shadow HOST; see CLAUDE.md's shadow
    // rules — a bare `document.pointerLockElement === canvas` is ALWAYS false
    // in an app window and silently killed the whole v86 mouse pipeline).
    const isLocked = () => pl.locked();

    // Mouse-pipeline debug (CLAUDE.md's instrumentation rule): flip
    // localStorage["yore.machines.mouseDebug"]="1" and every capture decision
    // logs with a [machines-mouse] prefix (moves sampled, drops included).
    const dbg = mouseDbg("v86");
    let moveCount = 0;

    // Seamless (absolute) pointer state (#727). v86 emulates VMware's vmmouse
    // absolute device; when the guest's driver activates it, the worker mirrors
    // a `mouse-abs-mode` signal here and we switch from pointer-lock capture
    // (relative PS/2 deltas) to 1:1 absolute tracking — the cursor is hidden
    // (the guest draws its own) and no click-to-capture / Esc dance is needed.
    // A function declaration (hoisted) so worker.onmessage above can call it.
    //
    // `forceRelative` is the escape hatch when a half-installed Tools mouse
    // driver leaves seamless mode on but the guest cursor dead: Shift+click
    // captures the pointer and routes relative PS/2 deltas until Esc releases.
    let absoluteActive = false;
    let forceRelative = false;
    const seamless = () => absoluteActive && !forceRelative;
    function setAbsolutePointer(on: boolean) {
      if (on === absoluteActive) return;
      absoluteActive = on;
      dbg("vmmouse absolute →", on, forceRelative ? "(forceRelative)" : "");
      if (on && !forceRelative) {
        try {
          if (isLocked()) pl.exit();
        } catch {
          /* ignore */
        }
        canvas.style.setProperty("cursor", "none");
      } else if (!on && !forceRelative) {
        canvas.style.removeProperty("cursor");
      }
    }

    const isActive = () => focused || isLocked();

    const onKeySample = (k: KeySample) => {
      if (!isActive()) return;
      const codes = translator.translate(k.code, k.keyCode, k.kind === "down", k.repeat);
      if (codes.length) {
        k.preventDefault();
        worker.postMessage({ type: "scancodes", codes });
      }
    };

    const releaseHeldKeys = () => {
      const codes = translator.releaseAll();
      if (codes.length) worker.postMessage({ type: "scancodes", codes });
    };

    const onMove = (p: PointerSample) => {
      if (seamless()) {
        // Seamless: forward the pointer's canvas-relative position (no lock).
        const [x, y, w, h] = v86AbsPayload(p.clientX, p.clientY, canvas.getBoundingClientRect());
        // Stock v86 MouseAdapter ALWAYS sends mouse-delta alongside mouse-absolute.
        // Guest vmmouse wakes on the resulting PS/2 IRQ12, ignores those bytes,
        // and reads absolute coords from the VMware backdoor. Machines disables
        // the DOM adapter, so without this dual-send (and the libv86
        // mouse_fake_event wake on queue push) the absolute queue fills and the
        // guest cursor only updates when a click happens to raise IRQ12.
        const dx = p.movementX;
        const dy = p.movementY;
        if (++moveCount % 200 === 1) dbg("abs+delta", x, y, "dxy", dx, dy);
        worker.postMessage({ type: "mouse-abs", x, y, w, h });
        // A zero movement still needs an IRQ wake (QEMU nudges dx by 1). The
        // worker/PS2 path treats (0,0) as a no-op, so send a 1-unit nudge.
        worker.postMessage({
          type: "mouse-delta",
          dx: dx || (dy ? 0 : 1),
          dy,
        });
        return;
      }
      if (!isLocked()) {
        if (++moveCount % 200 === 1) dbg("move dropped (pointer not locked)");
        return;
      }
      if (++moveCount % 200 === 1) dbg("delta", p.movementX, p.movementY);
      worker.postMessage({ type: "mouse-delta", dx: p.movementX, dy: p.movementY });
    };
    const onDown = (p: PointerSample) => {
      canvas.focus();
      // Relative mode: the first click captures the pointer (VirtualBox-style;
      // Esc releases it). Absolute/seamless mode needs no capture — buttons
      // flow straight through. Shift+click forces relative capture even when
      // the guest has enabled vmmouse (recovery after a broken Tools install).
      if (seamless() && p.shift && !isLocked()) {
        forceRelative = true;
        canvas.style.removeProperty("cursor");
        dbg("mousedown → forceRelative + requestPointerLock");
        pl.request();
        return;
      }
      if (!seamless() && !isLocked()) {
        dbg("mousedown → requestPointerLock");
        pl.request();
        return;
      }
      if (p.button < 3) buttons[p.button] = true;
      dbg("button down", p.button);
      worker.postMessage({ type: "mouse-button", buttons: [...buttons] });
    };
    const onUp = (p: PointerSample) => {
      if (!seamless() && !isLocked()) return;
      if (p.button < 3) buttons[p.button] = false;
      dbg("button up", p.button);
      worker.postMessage({ type: "mouse-button", buttons: [...buttons] });
    };
    const onWheel = (w: WheelSample) => {
      if (!seamless() && !isLocked()) return;
      w.preventDefault();
      worker.postMessage({ type: "mouse-wheel", delta: w.dy < 0 ? 1 : -1 });
    };
    const onFocus = () => {
      focused = true;
    };
    const onBlur = () => {
      focused = false;
      releaseHeldKeys();
    };
    const onPointerLockChange = (locked: boolean) => {
      dbg("pointerlockchange → locked:", locked, forceRelative ? "(forceRelative)" : "");
      worker.postMessage({ type: "mouse-pointer-lock", on: locked });
      if (!locked) {
        releaseHeldKeys();
        if (forceRelative) {
          forceRelative = false;
          dbg("forceRelative cleared");
          if (absoluteActive) canvas.style.setProperty("cursor", "none");
        }
      }
    };

    // Canvas-scoped: mousemove/mousedown/wheel/contextmenu/focus/blur.
    // Window-scoped (matching the original's `window.addEventListener`
    // choices): mouseup (so a release outside the canvas is never missed)
    // and keydown/keyup (SDL-style broad capture, gated by isActive()
    // inside the handler — see the module header). Document-scoped:
    // pointerlockchange (`pl.onChange`).
    const disposers: Dispose[] = [
      onElementPointerStream(canvas, { onMove, onDown, onContextMenu: (p) => p.preventDefault() }),
      onGlobalPointerStream({ onUp }),
      onElementWheel(canvas, onWheel),
      (() => {
        const controller = new AbortController();
        canvas.addEventListener("focus", onFocus, { signal: controller.signal });
        return () => controller.abort();
      })(),
      (() => {
        const controller = new AbortController();
        canvas.addEventListener("blur", onBlur, { signal: controller.signal });
        return () => controller.abort();
      })(),
      onGlobalKeys(onKeySample),
      pl.onChange(onPointerLockChange),
    ];

    return {
      display: screen,
      // Virtual hardware shown as status-bar indicators: IDE hard disk, ATAPI
      // CD (always present — insertCd targets it), optional pc_vfs 9p share(s),
      // NIC, and SB16/PC-speaker. Ids keep dual-HDD LEDs from cross-flashing.
      devices: [
        { kind: "hdd", id: "root" },
        { kind: "cdrom", id: "cdrom" },
        ...(config.pc_vfs_9p
          ? [{ kind: "hdd" as const, id: "yorevfs", label: "Yore files (virtio-9p)" }]
          : []),
        ...(config.pc_vfs_9p_extra
          ? [
              {
                kind: "hdd" as const,
                id: "yorevfs-extra",
                label: "pc files (virtio-9p extra)",
              },
            ]
          : []),
        { kind: "network" },
        { kind: "audio", label: "Sound Blaster 16 + PC speaker" },
      ] as MachineDevice[],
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
        worker.postMessage({ type: "reset" });
      },
      serial(uart) {
        // Channel 1 is the guest-agent transport by contract: prefer the named
        // virtio-serial port (#642) when the profile enabled it, else fall back
        // to COM2. Other uarts return null (callers must handle no channel).
        if (uart === serialBridge.uart) {
          return vserialBridge ? vserialBridge.channel : serialBridge.channel;
        }
        return null;
      },
      async insertCd(image) {
        // Hot-insert a CD image (#435). Transfer the ArrayBuffer to the worker
        // (zero-copy) — the contract says insertCd takes buffer ownership.
        await mediaOps.enqueue(() => requestMediaOp("insert-cd", image));
      },
      async ejectCd() {
        await mediaOps.enqueue(() => requestMediaOp("eject-cd"));
      },
      async saveState() {
        const id = ++saveSeq;
        const result = await new Promise<SaveResult>((resolve) => {
          pendingSaves.set(id, resolve);
          worker.postMessage({ type: "save", id });
        });
        if (result.error) throw new Error(result.error);
        return new Blob([result.buf as ArrayBuffer]);
      },
      async saveDisk() {
        const id = ++diskSaveSeq;
        const result = await new Promise<SaveDiskResult>((resolve) => {
          pendingDiskSaves.set(id, resolve);
          worker.postMessage({ type: "save-disk", id });
        });
        if (result.error) throw new Error(result.error);
        const packed = packFromV86State(result.state);
        // Empty overlay (no dirty blocks) → empty Blob so the store clears.
        if (packed.byteLength <= 16) return new Blob([]);
        const copy = new Uint8Array(packed.byteLength);
        copy.set(packed);
        return new Blob([copy]);
      },
      async destroy() {
        // Drop late 9P replies from every device once the VM is going away.
        for (const bridge of ninepBridges.values()) bridge.close();
        audioBridge.destroy();
        stopCtlVsock?.();
        vsockMux?.destroy();
        try {
          unregisterVmDns?.();
          netPort?.detach();
        } catch {
          /* ignore */
        }
        try {
          if (isLocked()) pl.exit();
        } catch {
          /* ignore */
        }
        for (const off of disposers) off();
        // Ask the worker to power down, then terminate it.
        await new Promise<void>((resolve) => {
          const onDestroyed = (e: MessageEvent) => {
            if ((e.data as { type?: string })?.type === "destroyed") {
              worker.removeEventListener("message", onDestroyed);
              resolve();
            }
          };
          worker.addEventListener("message", onDestroyed);
          worker.postMessage({ type: "destroy" });
          setTimeout(resolve, 1000); // don't hang teardown if the worker is wedged
        });
        worker.terminate();
        screen.dispose();
      },
    };
  },
};
