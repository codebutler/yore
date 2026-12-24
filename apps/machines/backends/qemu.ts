// qemu.ts — the QEMU (wasm) backend: modern x86_64 guests via a vendored
// build of ktock/qemu-wasm (QEMU 8.2 + wasm TCG), running OFF the main thread
// (#428-C).
//
// The engine (qemu-system-x86_64.{js,wasm,worker.js}), BIOS roms, and the
// busybox guest image are vendored under vendor/qemu/ (like doom/scummvm)
// and load lazily by URL on first boot — nothing is fetched until a qemu
// profile starts. The emulator itself is instantiated inside a module worker
// (qemu-worker.js); QEMU's main() then runs on a nested worker pthread
// (-sPROXY_TO_PTHREAD), so this host module only blits frames and forwards
// input — the v86.ts shape exactly.
//
// Display comes from the vendored `-display wasm` backend patch
// (vendor/qemu/wasm-display.patch): the worker polls the guest framebuffer
// and ships ImageBitmaps; input goes back as QKeyCode names + a pointer that
// is ABSOLUTE for x86 GUI guests (usb-tablet: cursor tracks the host 1:1, no
// pointer-lock capture) and relative-under-pointer-lock for the -M virt arch
// guests (config.absPointer selects). Save-state rides
// QEMU file migration (worker "save" round-trip); restore boots with
// `-incoming`. Snapshots are engine-version-bound — an incompatible snapshot
// makes QEMU exit during construction, which surfaces as a boot rejection
// (the contract's required "reject cleanly" path).
//
// exclusive:false — each boot imports a fresh ES6 module instance inside its
// own worker (no shared classic-glue globals), so several QEMU guests can run
// at once, and no emscripten-slot is needed.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Same retained Canvas blit/pointer-lock/keyboard shape
// as v86.ts; native realization stays renderer-private.

import { createV86NetworkStream } from "../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../sdk/system/vnet.ts";
import { registerVmName } from "../../../sdk/system/vnet/guests.ts";
import { getInstalledImage } from "../image-store.ts";
import { MONITOR_CHR_SLOT, QEMU_PROFILES } from "./qemu-catalog.ts";
import { audioDebugOn, mouseDbg } from "./mouse-debug.ts";
import { qcodeForKeyEvent } from "./qemu-keymap.ts";
import { mountGuestScreen } from "./screen.ts";
import type { Box, PointerSample } from "../../../sdk/gui/toolkit.ts";
import { Canvas } from "../../../sdk/gui/toolkit.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createSerialBridge } from "./v86-serial-bridge.ts";
import { createAudioBridge, type QemuAudioBridge } from "./qemu-audio-bridge.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { VsockMux } from "./vsock-mux.ts";
import { createAsyncOperationQueue } from "../media-ops.ts";
import { onGlobalKeys, type KeySample } from "../../../sdk/system/environment/host.ts";
import type { Dispose } from "../../../sdk/system/lifecycle.ts";
import { readClipboardForGuest } from "../../../sdk/lib/emulator/clipboard.ts";
import { writeSystemClipboardRaw } from "../../../sdk/system/clipboard.ts";
import type {
  Backend,
  ImageAsset,
  MachineDevice,
  Profile,
  SettingsField,
  VmHandle,
} from "./backend-types.ts";
import type { CanvasPixels } from "../../../sdk/gui/canvas.ts";
import { canvasBlitTarget } from "../../../sdk/gui/canvas-surface.ts";
import {
  createBackendLifetime,
  retireBackendWorker,
  runBackendCleanup,
  type BackendWorker,
  unlessAborted,
} from "./backend-lifetime.ts";

const MB = 1024 * 1024;
const MEMORY_CHOICES = [256, 512, 1024].map((n) => n * MB);

// Lazy-disk stall watchdog: the worker brackets every blocking lazy-disk
// fetch with "disk-fetch" trace posts, and postMessage enqueues synchronously,
// so the "start" event reaches the host even when the Atomics.wait right after
// it never wakes (a stalled part parks the worker thread). A blocking fetch
// left open for DISK_STALL_MS = the thread is wedged on that exact part URL —
// surface it in the status bar instead of the silent half-drawn-frame freeze
// this replaced. (This targets the KNOWN freeze — a disk-fetch park. A worker
// wedge with no fetch outstanding, e.g. a busy wasm loop, isn't caught here;
// the queued fix is a timeout on the sync-fetch Atomics.wait itself.) 5s is
// well clear of any real cold-boot part fetch, so no false positives.
const DISK_STALL_MS = 5000;

// `-monitor none` (BASE_ARGS) suppresses QEMU's default monitor on every
// profile. We DROP that pair and supply a wasm-chardev human monitor instead
// (the Debug Console) — an explicit swap, not a reliance on QEMU's
// multi-`-monitor` semantics.
function withoutMonitorNone(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-monitor" && args[i + 1] === "none") {
      i++;
      continue;
    }
    const arg = args[i];
    if (arg !== undefined) out.push(arg);
  }
  return out;
}

// Distinct MACs per booted qemu guest, in the project's 52:54:00:cb:01:NN
// range (v86 owns 52:54:00:cb:00:NN) — one for the guest NIC, one for its
// vnet tap port, so two running VMs never collide on the bridge. Module-level
// on purpose: a shared allocation counter, like v86.ts's nextMacByte.
let nextMacByte = 0x10;
function nextMac(): string {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:01:${n.toString(16).padStart(2, "0")}`;
}

// Vendored asset URLs resolved against THIS module (correct whatever the
// document base / pr-preview subpath) — the v86 pattern. The worker fetches
// them itself.
const vendorUrl = (name: string) => new URL(`../../../vendor/qemu/${name}`, import.meta.url).href;

// The qemu-native config knobs this backend reads. Profile.config is
// backend-private per backend-types.ts's contract — narrowed here at the one
// place qemu.ts interprets its own config.
interface QemuMedia {
  kind: "fda" | "hda" | "cdrom";
  /** #605 lazy (part-streamed) boot medium: pre-downloadable via imageAssets */
  lazy?: boolean;
  url?: string;
  size?: number;
  chunkSize?: number;
  /** installed-image swap: the store's disk-backed Blob rides to the worker */
  blob?: Blob;
  [key: string]: unknown;
}
interface QemuConfig {
  engineFiles: string[];
  pack: string[];
  engineJs: string;
  args: string[];
  media?: QemuMedia | null;
  net?: boolean;
  // Guest-facing NIC device model (default virtio-net-pci). Legacy Windows
  // guests (9x/2000) can't drive virtio-net but ship an in-box AMD PCnet
  // driver, so their profiles set `nicModel: "pcnet"` — the -netdev wasm vnet
  // bridge is model-agnostic (raw Ethernet frames), so any NIC model rides it.
  nicModel?: string;
  guestAgent?: boolean;
  clipboard?: boolean;
  /** #644: expose /Ctl over virtio-vsock (host↔guest desktop-control socket,
   *  independent of the NIC/TCP path). Requires an engine + guest built with
   *  the vsock device/driver — off by default until that rebuild lands. */
  ctlVsock?: boolean;
  /** #727: guest sound via the `wasm` audiodev (audio/wasm.c) + an AC97 card.
   *  The worker drains the PCM ring and the host plays it on the shared
   *  AudioContext. Set on the x86 profiles (their BASE_ARGS carry the device). */
  audio?: boolean;
  memoryBytes?: number;
  // Absolute pointing: the profile boots with `-usb -device usb-tablet` (x86
  // GUI guests) so the guest cursor tracks the host 1:1 via WASM_INPUT_MOUSE_ABS
  // and no pointer-lock capture. Profiles without it (the -M virt arch guests,
  // whose engines predate the ABS handler and run text consoles) keep the
  // relative PS/2 pointer-lock path.
  absPointer?: boolean;
  // The profile carries the auxiliary `toolscd` ATAPI drive (qemu-catalog's
  // TOOLS_CD_ARGS) — disk/CD-booting x86 guests. Gates the clickable CD
  // indicator + insertCd/ejectCd on the VmHandle below.
  opticalDrive?: boolean;
}

// ── The worker↔host postMessage protocol (qemu-worker.js stays plain .js;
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
  buf?: ArrayBuffer;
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
  | { type: "frame"; width: number; height: number; pixels: Uint8ClampedArray; resized?: boolean }
  | SaveResult
  | SaveDiskResult
  | MediaResult
  | { type: "net-send"; frame: Uint8Array }
  | { type: "vsock-out"; packet: Uint8Array }
  | { type: "disk-error"; message: string }
  | { type: "disk-fetch"; phase: string; url: string }
  | { type: "serial-out"; uart: number; data: Uint8Array }
  | { type: "clip-out"; text?: string }
  | { type: "clip-owns"; id: number; owns: boolean }
  | { type: "audio"; pcm: Int16Array; freq: number; channels: number }
  | { type: "disk-activity"; kind: "hdd" | "cdrom" | "floppy"; id?: string };

export const qemuBackend: Backend = {
  id: "qemu",
  // Arch-neutral since #640: the catalog spans x86-64 plus the aarch64/riscv64
  // virt targets, so the old "(x86-64 PC)" suffix would lie.
  label: "QEMU",
  exclusive: false,
  catalog(): Profile[] {
    return QEMU_PROFILES;
  },
  imageAssets(profile): ImageAsset[] {
    // The derived x86 profiles' lazy (part-streamed) boot medium — the
    // manager pre-downloads it into the machines image store (#605); boot()
    // below hands the stored Blob to the worker, which serves guest disk
    // reads from it synchronously instead of the sync network-fetch bridge.
    const m = (profile.config as unknown as QemuConfig).media;
    if (!m?.lazy || !m.url || !m.size || !m.chunkSize) return [];
    // Display name = the guest's name, not the URL basename: the copy.sh part
    // scheme's dotfile URLs (…/winxp/.img) have no basename, so imageName()
    // would show a bare ".img" in the download sheet.
    return [{ url: m.url, size: m.size, chunkSize: m.chunkSize, name: profile.name }];
  },
  settingsFields(profile): SettingsField[] {
    const c = profile.config as unknown as QemuConfig;
    const memDefault = c.memoryBytes ?? 512 * MB;
    return [
      {
        kind: "bytes",
        key: "memoryBytes",
        label: "Base Memory",
        default: memDefault,
        choices: MEMORY_CHOICES.includes(memDefault)
          ? MEMORY_CHOICES
          : [...MEMORY_CHOICES, memDefault].sort((a, b) => a - b),
      },
    ];
  },
  async boot(
    container: Box,
    profile,
    savedState,
    onProgress,
    diskOverlay,
    _nvram,
    _vmId,
    signal,
  ): Promise<VmHandle> {
    const config = profile.config as unknown as QemuConfig;

    // Everything the guest needs is vendored (all three arches under
    // vendor/qemu/, #640) — hand the worker same-origin URLs; it fetches
    // lazily (the engine wasm streams straight into WebAssembly compilation).
    const files: Record<string, string> = {};
    for (const name of [...config.engineFiles, ...config.pack]) {
      files[name] = vendorUrl(name);
    }

    const cv = new Canvas();
    let curW = 720;
    let curH = 400;
    cv.backing(curW, curH).tabIndex(0);
    const screen = mountGuestScreen(container, cv, { width: curW, height: curH });
    const lifetime = createBackendLifetime();
    const disposers: Dispose[] = [];
    let netPort: { id: string; detach(): void } | null = null;
    let netMac: string | null = null;
    let unregisterVmDns: (() => void) | null = null;
    let teardown = () =>
      runBackendCleanup([
        () => {
          screen.dispose();
        },
      ]);
    try {
      const blit = canvasBlitTarget(cv);

      const worker: BackendWorker = new Worker(new URL("./qemu-worker.ts", import.meta.url), {
        type: "module",
      });

      teardown = () =>
        runBackendCleanup([
          () => retireBackendWorker(worker),
          () => {
            screen.dispose();
          },
        ]);

      // createNetBridge/createSerialBridge (v86-net-bridge.js/v86-serial-bridge.js,
      // out of scope for this conversion) declare their `worker` param as a loose
      // `{ postMessage: (m, t?) => void }` shape via JSDoc — Worker's own
      // postMessage is overloaded (transfer-array vs. options-object forms),
      // which TS's structural check doesn't collapse onto that single-signature
      // shape. A thin same-shape wrapper satisfies both without a cast.
      const postToWorker = {
        postMessage: (m: unknown, t?: Transferable[]) => {
          if (!lifetime.isActive()) return;
          if (t) worker.postMessage(m, t);
          else worker.postMessage(m);
        },
      };

      // VirtualBox-style status-bar LEDs — NIC + audio have real host-side
      // events today; guest block-device IO isn't surfaced yet.
      const activity = createActivityEmitter();

      // vnet bridge (profiles with `net: true`): the emulated NIC lives in the
      // worker (the -netdev wasm ring seam), so guest→host frames arrive as
      // "net-send" messages and host→guest frames go back as "net-recv" — the
      // exact v86 shape, so the bridge + tcpip stream helper are shared. Both
      // directions pulse the network LED.
      const netBridge = config.net
        ? createNetBridge(postToWorker, () => {
            activity.pulse("network");
          })
        : null;

      // qemu-guest-agent channel (profiles with `guestAgent: true`): chardev
      // slot 0 ↔ the guest's org.qemu.guest_agent.0 virtio-serial port. The
      // worker speaks the v86 serial-bridge message shape with `uart` ≡ slot,
      // so the shared bridge + apps/machines/guest-agent/qga.js client work unchanged.
      const gaBridge = config.guestAgent ? createSerialBridge(postToWorker, 0) : null;

      // Debug Console: the QEMU human monitor on the top wasm-chardev slot,
      // always attached and exposed to the manager as VmHandle.monitor. The
      // manager keeps the console panel hidden until the user opens it from the
      // toolbar — but the monitor is always live, so a guest that wedges can be
      // inspected on the spot (you can't attach a monitor to an already-frozen
      // guest after the fact). An idle monitor emits no bytes, so this is free.
      const monBridge = createSerialBridge(postToWorker, MONITOR_CHR_SLOT);
      // Audio (#727): the worker drains the wasm audiodev PCM ring and posts
      // chunks here; the bridge schedules them on the shared AudioContext.
      const audioBridge: QemuAudioBridge | null = config.audio ? createAudioBridge() : null;

      // vsock /Ctl (#644): the engine's virtio-vsock-wasm device pipes raw vsock
      // packets through the worker's tx/rx rings; the whole protocol runs here on
      // the host in VsockMux, and serveCtlVsock binds the desktop-control seams to
      // it — the SAME seams the TCP transport uses (guest-services), so /Ctl
      // behaves identically whether a guest reaches it over the NIC or vsock.
      // Gated: only profiles whose engine+guest carry the vsock device/driver set
      // config.ctlVsock, so existing guests are untouched.
      const vsockMux = config.ctlVsock
        ? new VsockMux({
            send: (packet) => {
              worker.postMessage({ type: "vsock-in", packet }, [packet.buffer]);
            },
          })
        : null;
      let stopCtlVsock: (() => void) | null = null;
      if (vsockMux) {
        // Bind /Ctl asynchronously (the seams pull in the desktop app graph); the
        // guest can't open a vsock connection until it's fully booted, well after
        // this resolves.
        lifetime.own(
          Promise.all([
            import("../../../sdk/lib/emulator/vsock.ts"),
            import("../../../sdk/system/vnet/guest-services.ts"),
          ]).then(([{ serveCtlVsock }, { buildGuestCtlSeams }]) => {
            if (lifetime.isActive()) stopCtlVsock = serveCtlVsock(vsockMux, buildGuestCtlSeams());
          }),
        );
      }

      let bootResolve!: () => void;
      let bootReject!: (err: Error) => void;
      const booted = new Promise<void>((res, rej) => {
        bootResolve = res;
        bootReject = rej;
      });
      // Boot may fail while an earlier setup await is outstanding; retain its
      // original rejection for await booted without an unhandled interim event.
      void booted.catch(() => {});

      const pendingSaves = new Map<number, (v: SaveResult) => void>();
      const pendingDiskSaves = new Map<number, (v: SaveDiskResult) => void>();
      let saveSeq = 0;
      let diskSaveSeq = 0;
      const pendingMedia = new Map<number, (v: MediaResult) => void>();
      let mediaSeq = 0;
      const mediaOps = createAsyncOperationQueue();
      const pendingClipProbes = new Map<number, (v: boolean) => void>();
      let clipProbeSeq = 0;
      // Set when the worker dies. Every request waits for a reply the worker
      // will now never post, so each one is settled with this error instead,
      // in flight or issued later.
      let workerError: string | null = null;
      const failInFlight = (message: string) => {
        workerError = message;
        for (const resolve of pendingSaves.values())
          resolve({ type: "save-result", id: 0, error: message });
        for (const resolve of pendingDiskSaves.values())
          resolve({ type: "save-disk-result", id: 0, error: message });
        for (const resolve of pendingMedia.values())
          resolve({ type: "media-result", id: 0, error: message });
        for (const resolve of pendingClipProbes.values()) resolve(false);
        pendingSaves.clear();
        pendingDiskSaves.clear();
        pendingMedia.clear();
        pendingClipProbes.clear();
      };

      // Watchdog state (see DISK_STALL_MS): the worker brackets every blocking
      // lazy-disk fetch with "disk-fetch" trace posts, so a stall report can
      // name the exact part URL the thread parked on.
      let stalled = false;
      let lastDisk: { phase: string; url: string; at: number } | null = null;

      worker.onmessage = (e: MessageEvent) => {
        if (!lifetime.isActive()) return;
        const m = e.data as WorkerToHost;
        switch (m.type) {
          case "ready":
            bootResolve();
            break;
          case "error":
            bootReject(new Error(m.message));
            break;
          case "worker-log":
            console.warn("[qemu worker]", m.message);
            break;
          case "download-progress":
            // Boot-image fetch progress (derived x86 profiles stream their disk
            // image from the v86 host), then once with done:true on the first
            // painted frame — the guest is up.
            if (!onProgress) break;
            if (m.done) onProgress({ loaded: 0, done: true });
            else onProgress({ loaded: m.loaded || 0, total: m.total, fileName: m.fileName });
            break;
          case "frame": {
            // The window can close before destroy(): Machines flushes the disk
            // and snapshot first, and the worker keeps drawing meanwhile. With
            // the surface gone there is nowhere to put the frame.
            if (cv.lifecycle !== "mounted") break;
            const pixels: CanvasPixels = {
              width: m.width,
              height: m.height,
              data: m.pixels,
            };
            if (m.resized && (curW !== pixels.width || curH !== pixels.height)) {
              curW = pixels.width;
              curH = pixels.height;
              cv.backing(curW, curH);
              screen.setSize(curW, curH);
            }
            blit.blitPixels(pixels, 0, 0);
            break;
          }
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
          case "net-send":
            netBridge?.deliver(m.frame);
            break;
          case "vsock-out":
            vsockMux?.deliver(m.packet);
            break;
          case "disk-error":
            // A lazy-disk part fetch failed (e.g. the image host went away) —
            // surface it in the VM's status bar, not just the console.
            console.error("[qemu]", m.message);
            onProgress?.({ loaded: 0, error: "disk error — image unreachable" });
            break;
          case "disk-fetch":
            // Any disk-fetch message that arrives while stalled means the worker
            // thread executed past the park (a glacial part finally landed, or a
            // retry advanced) — clear the stall banner via the progress seam.
            if (stalled) {
              stalled = false;
              console.warn("[qemu] worker recovered — disk fetch advanced");
              onProgress?.({ loaded: 0, done: true });
            }
            lastDisk = { phase: m.phase, url: m.url, at: Date.now() };
            if (m.phase === "retry" || m.phase === "error") {
              console.warn(`[qemu] lazy-disk fetch ${m.phase}: ${m.url}`);
            }
            break;
          case "serial-out":
            if (gaBridge && m.uart === gaBridge.uart) gaBridge.deliver(m.data);
            else if (m.uart === monBridge.uart) monBridge.deliver(m.data);
            break;
          case "clip-out":
            // Guest copied text → mirror to the browser clipboard. Best-effort:
            // writeText needs the document focused (the guest canvas is) and can
            // still reject (permissions/headless) — never surface it.
            if (config.clipboard && m.text) {
              lifetime.own(writeSystemClipboardRaw(m.text));
              lastClip = m.text;
            }
            break;
          case "clip-owns": {
            const resolve = pendingClipProbes.get(m.id);
            if (resolve) {
              pendingClipProbes.delete(m.id);
              resolve(m.owns);
            }
            break;
          }
          case "audio":
            // Guest PCM chunk from the wasm audiodev ring (#727).
            activity.pulse("audio");
            audioBridge?.deliver(m.pcm, m.freq, m.channels);
            break;
          case "disk-activity":
            activity.pulse(m.kind, m.id);
            break;
        }
      };
      // A worker that dies (an abort, an allocation failure) posts neither
      // "ready" nor "error", nor any reply after boot; without this, boot and
      // every in-flight request wait for it forever.
      worker.onerror = (ev) => {
        if (!lifetime.isActive()) return;
        const message = ev.message || "qemu worker crashed";
        console.error("[qemu] worker died:", message);
        bootReject(new Error(message));
        failInFlight(message);
      };

      // The watchdog runs host-side on purpose: it must keep ticking while the
      // WORKER's thread is the thing that parked. A blocking lazy-disk fetch
      // (phase "start"/"retry") left open past DISK_STALL_MS = the worker parked
      // on that part's Atomics.wait. Fires once per stall episode.
      const watchdog = setInterval(() => {
        if (!lifetime.isActive()) return;
        if (stalled || !lastDisk) return;
        if (lastDisk.phase !== "start" && lastDisk.phase !== "retry") return;
        const openMs = Date.now() - lastDisk.at;
        if (openMs < DISK_STALL_MS) return;
        stalled = true;
        console.error(
          `[qemu] emulator worker stalled — blocked on disk fetch ${lastDisk.url} (${String(Math.round(openMs / 1000))}s)`,
        );
        onProgress?.({ loaded: 0, error: "emulator stalled on a disk fetch (see console)" });
      }, 1000);

      teardown = () =>
        runBackendCleanup([
          () => {
            clearInterval(watchdog);
          },
          () => {
            stopCtlVsock?.();
            stopCtlVsock = null;
          },
          () => {
            vsockMux?.destroy();
          },
          () => {
            audioBridge?.destroy();
          },
          () => {
            unregisterVmDns?.();
            unregisterVmDns = null;
          },
          () => {
            try {
              netPort?.detach();
            } finally {
              netPort = null;
            }
          },
          () => {
            try {
              if (!config.absPointer && cv.isPointerLocked()) cv.exitPointerLock();
            } catch {}
          },
          ...disposers.splice(0),
          () => {
            bootReject(new Error("QEMU VM destroyed"));
            failInFlight("QEMU VM destroyed");
            return retireBackendWorker(worker);
          },
          () => {
            screen.dispose();
          },
        ]);

      const memoryBytes = config.memoryBytes ?? 512 * MB;
      // The GUEST NIC's MAC (the `-device …,mac=` one) — distinct from the vnet
      // tap port's MAC below. Captured because it's what the passive address
      // learner sees as the frame source, i.e. the per-VM identity the manager's
      // Network section / reach policy key on (plan L9).
      let guestNicMac: string | null = null;
      const args = [
        "-m",
        `${String(Math.round(memoryBytes / MB))}M`,
        ...withoutMonitorNone(config.args),
        // Debug Console: the human monitor on a wasm-chardev ring (replacing the
        // stripped `-monitor none`), plus guest-error logging → the worker
        // console. Always on — an idle monitor is free, and it must already be
        // attached when a guest wedges. See MONITOR_CHR_SLOT (qemu-catalog.js).
        "-chardev",
        `wasm,id=mon0,slot=${String(MONITOR_CHR_SLOT)}`,
        "-monitor",
        "chardev:mon0",
        "-d",
        "guest_errors",
        // The NIC pair is appended per boot (not in the catalog argv) so each
        // running guest gets a unique MAC on the shared vnet bridge. The device
        // model defaults to virtio-net-pci; legacy Windows guests override it
        // (config.nicModel = "pcnet") to a NIC they have an in-box driver for.
        // romfile= (empty) suppresses the PXE option ROM (efi-virtio.rom / the
        // model's PXE ROM aren't in the vendored /pack/ set and nothing netboots;
        // without this QEMU exits at construction with "failed to find romfile").
        ...(config.net
          ? [
              "-netdev",
              "wasm,id=n0",
              "-device",
              `${config.nicModel ?? "virtio-net-pci"},netdev=n0,mac=${(guestNicMac ??= nextMac())},romfile=`,
            ]
          : []),
        // virtio-vsock over the wasm ring seam (#644). guest-cid=3 is the first
        // guest CID (VMADDR_CID_HOST=2). The device sits on the PCI bus; the
        // guest's stock virtio-vsock driver binds it and exposes AF_VSOCK, over
        // which pcctl reaches the host's /Ctl listener on CTL_PORT.
        ...(config.ctlVsock ? ["-device", "virtio-vsock-wasm-pci,guest-cid=3"] : []),
        ...(savedState ? ["-incoming", "file:/state.bin"] : []),
      ];
      const transfer: ArrayBuffer[] = [];
      let savedBuf: ArrayBuffer | null = null;
      if (savedState) {
        savedBuf = await savedState.arrayBuffer();
        transfer.push(savedBuf);
      }
      // Downloaded-image swap (#605): a lazy medium already in the machines
      // image store rides into the worker as a Blob (structured clone is a
      // reference to the disk-backed bytes, not a copy); the worker then serves
      // guest disk reads from it synchronously — no network, no
      // Atomics fetch bridge in the hot path. Not installed → the url streams
      // part-by-part exactly as before.
      let media = config.media ?? null;
      // The worker has a copy; the file is there for it as long as this side
      // has its own (readBlob), which the machine keeps until it goes.
      const images: Blob[] = [];
      if (media?.lazy && media.url) {
        try {
          const blob = await getInstalledImage(media.url);
          if (blob) {
            media = { ...media, blob };
            images.push(blob);
          }
        } catch (e) {
          console.warn("[machines] image store read failed — streaming:", e);
        }
      }

      // Chardev ring slots the worker should pump: the monitor slot (always) and
      // the guest-agent slot (0) when the profile has an agent.
      const chrSlots = [...(gaBridge ? [gaBridge.uart] : []), monBridge.uart];
      let diskOverlayBuf: ArrayBuffer | null = null;
      if (diskOverlay && diskOverlay.size > 0) {
        diskOverlayBuf = await diskOverlay.arrayBuffer();
        transfer.push(diskOverlayBuf);
      }
      worker.postMessage(
        {
          type: "init",
          engineJs: config.engineJs,
          files,
          pack: config.pack,
          media,
          net: !!config.net,
          ctlVsock: !!config.ctlVsock,
          // The worker cannot read localStorage; qemu-audio-bridge.ts names the flag.
          audioDebug: audioDebugOn(),
          chrSlots,
          // The HMP monitor slot: insertCd/ejectCd drive `eject -f`/`change` by
          // writing into this chardev's guest-bound ring (#641).
          monitorSlot: monBridge.uart,
          clip: !!config.clipboard,
          audio: !!config.audio,
          args,
          savedState: savedBuf,
          diskOverlay: diskOverlayBuf,
        },
        transfer,
      );

      await unlessAborted(signal, booted);

      async function requestMediaOp(
        type: "insert-cd" | "eject-cd",
        image?: ArrayBuffer,
      ): Promise<void> {
        if (workerError) throw new Error(workerError);
        const id = ++mediaSeq;
        const result = new Promise<MediaResult>((resolve) => {
          pendingMedia.set(id, resolve);
        });
        if (image) worker.postMessage({ type, id, data: image }, [image]);
        else worker.postMessage({ type, id });
        const m = await result;
        if (m.error) throw new Error(m.error);
      }

      // ── vnet: bridge the guest NIC onto the virtual LAN (v86.ts's shape) ────
      // Bring the LAN up transiently (persist:false) so a VM boot never clobbers
      // the user's saved TCP/IP enabled-preference. Best-effort: a vnet failure
      // degrades to "no network", it must never fail the boot.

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
          console.warn("[machines] vnet attach failed — guest will have no network:", e);
        }
      }

      // ── Input capture (host-side; forwarded to the worker) ──────────────────
      // Two pointer modes, chosen per profile (config.absPointer):
      //  • ABSOLUTE (x86 GUI guests booted with `-usb -device usb-tablet`): the
      //    guest cursor tracks the host cursor 1:1 — no pointer-lock capture, no
      //    relative accumulation. Position is sent as normalized 0..0x7fff canvas
      //    coordinates (WASM_INPUT_MOUSE_ABS), and the host cursor is hidden over
      //    the guest screen so only the guest's own cursor shows (a bare `none`
      //    is intentional — the guest OWNS the cursor here, so the pixelart-
      //    cursor-var rule doesn't apply).
      //  • RELATIVE (the -M virt arch guests, whose engines predate the ABS
      //    handler and run text consoles): the original PS/2-style relative mouse
      //    under pointer lock — first click captures, click-away releases.
      // Keyboard is QKeyCode names in both modes; capture is plain focus in
      // absolute mode, focus-or-pointer-lock in relative mode.
      const absPointer = !!config.absPointer;
      if (absPointer) cv.cursor("none");
      let focused = false;
      let buttonMask = 0;
      const heldKeys = new Set<string>();

      // Pointer-lock state (relative mode) is reported by the renderer-owned
      // Canvas capability; see v86.ts's identical path.
      const isLocked = () => cv.isPointerLocked();

      // Mouse-pipeline debug (CLAUDE.md's instrumentation rule): flip
      // localStorage["yore.machines.mouseDebug"]="1" and every capture decision
      // logs with a [machines-mouse] prefix (moves sampled, drops included).
      const dbg = mouseDbg("qemu");
      let moveCount = 0;

      // Browser→guest clipboard: on the canvas-focus click (a user gesture, so
      // readText is permitted) push the current browser clipboard to the guest,
      // deduped against the last value we saw either way. Best-effort.
      let lastClip = "";
      const syncClipboardToGuest = () => {
        if (!lifetime.isActive() || !config.clipboard) return;
        lifetime.own(
          readClipboardForGuest().then((text) => {
            if (lifetime.isActive() && text && text !== lastClip) {
              lastClip = text;
              worker.postMessage({ type: "clip-in", text });
            }
          }),
        );
      };

      const isActive = () => lifetime.isActive() && (focused || (!absPointer && isLocked()));

      const onKeySample = (k: KeySample) => {
        if (!isActive()) return;
        const name = qcodeForKeyEvent(k.code);
        if (!name) return;
        k.preventDefault();
        if (k.kind === "down") heldKeys.add(name);
        else heldKeys.delete(name);
        worker.postMessage({ type: "key", name, down: k.kind === "down" });
      };

      const releaseHeldKeys = () => {
        for (const name of heldKeys) {
          worker.postMessage({ type: "key", name, down: false });
        }
        heldKeys.clear();
      };

      // Map a pointer sample to the guest's framebuffer as normalized 0..0x7fff
      // (the canvas element IS the displayed guest screen; its rect covers
      // whatever scaled/letterboxed size it's shown at, so this stays correct
      // across window resize).
      const sendAbs = (p: PointerSample) => {
        const rect = cv.measure();
        if (rect.width <= 0 || rect.height <= 0) return;
        const clamp = (v: number) => Math.max(0, Math.min(0x7fff, Math.round(v * 0x7fff)));
        worker.postMessage({
          type: "mouse-abs",
          x: clamp((p.clientX - rect.left) / rect.width),
          y: clamp((p.clientY - rect.top) / rect.height),
        });
      };
      const onMove = (p: PointerSample) => {
        if (absPointer) {
          if (++moveCount % 200 === 1) dbg("abs move");
          sendAbs(p);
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
        cv.focus();
        // This click is a user gesture — a good moment to pull the browser
        // clipboard into the guest so an in-guest paste sees the latest text.
        syncClipboardToGuest();
        if (absPointer) {
          sendAbs(p); // land the button at the current position
        } else if (!isLocked()) {
          dbg("mousedown → requestPointerLock");
          cv.requestPointerLock();
          return; // first click just captures; no button event yet
        }
        if (p.button < 3) buttonMask |= 1 << p.button;
        dbg("button down", p.button);
        worker.postMessage({ type: "mouse-button", mask: buttonMask });
      };
      const onUp = (p: PointerSample) => {
        if (!absPointer && !isLocked()) return;
        if (p.button < 3) buttonMask &= ~(1 << p.button);
        worker.postMessage({ type: "mouse-button", mask: buttonMask });
      };
      const onWheel = (dy: number) => {
        if (absPointer ? !focused : !isLocked()) return;
        worker.postMessage({ type: "mouse-wheel", delta: dy < 0 ? 1 : -1 });
      };
      const onFocus = () => {
        focused = true;
      };
      const onBlur = () => {
        focused = false;
        releaseHeldKeys();
      };
      // Relative mode only: pointer-lock loss (Esc) releases the keyboard too.
      const onPointerLockChange = (locked: boolean) => {
        if (!lifetime.isActive()) return;
        dbg("pointerlockchange → locked:", locked);
        if (!locked) releaseHeldKeys();
      };

      cv.onPointer((p) => {
        if (!lifetime.isActive()) return;
        if (p.phase === "down") {
          cv.capturePointer(p.pointerId);
          onDown(p);
        } else if (p.phase === "move") onMove(p);
        else if (p.phase === "up") onUp(p);
      })
        .onRightClick(() => ({ type: "prevent-default" }))
        .onWheel((wheel) => {
          if (!lifetime.isActive()) return;
          if (absPointer ? !focused : !isLocked()) return;
          onWheel(wheel.deltaY);
          return { type: "prevent-default" };
        })
        .onFocusChange((next) => {
          if (!lifetime.isActive()) return;
          if (next) onFocus();
          else onBlur();
        });
      if (!absPointer) cv.onPointerLockChange(onPointerLockChange);
      disposers.push(onGlobalKeys(onKeySample));

      return {
        display: screen,
        // The boot medium's indicator (floppy/cdrom/hdd), the auxiliary tools
        // optical drive when the profile carries it (only when the boot medium
        // isn't itself a CD — else one cdrom glyph already stands for it), plus
        // the NIC when the profile bridges onto the vnet LAN. The cdrom glyph is
        // the one the manager makes clickable for insertCd/ejectCd.
        devices: [
          {
            kind:
              config.media?.kind === "fda"
                ? "floppy"
                : config.media?.kind === "cdrom"
                  ? "cdrom"
                  : "hdd",
            id: config.media ? "boot" : "root",
          },
          ...(config.opticalDrive && config.media?.kind !== "cdrom"
            ? [{ kind: "cdrom" as const, id: "toolscd" }]
            : []),
          ...(netPort ? [{ kind: "network" as const }] : []),
          ...(config.audio ? [{ kind: "audio" as const, label: "AC97 (wasm audio)" }] : []),
        ] as MachineDevice[],
        // vnet attachment for the manager's per-VM Network section (plan L9).
        // MAC = the guest NIC's (what the address learner keys on), not the tap
        // port's — see guestNicMac above.
        net: netPort ? { portId: netPort.id, mac: guestNicMac ?? netMac ?? "" } : null,
        onActivity: (cb) => {
          activity.onActivity(cb);
        },
        // The qemu-guest-agent byte channel, per the backend-types contract:
        // channel 1 is the QGA transport (v86 bridges COM2/ttyS1 there; here
        // it's the org.qemu.guest_agent.0 virtio-serial port).
        serial(uart) {
          return gaBridge && uart === 1 ? gaBridge.channel : null;
        },
        // The QEMU human monitor byte channel (Debug Console) — always present
        // for QEMU guests. The manager (vm-view) renders it as an interactive
        // console panel, opened on demand from the toolbar.
        monitor: monBridge.channel,
        // Removable optical media (#641): hot-swap a CD image into the auxiliary
        // `toolscd` ATAPI drive while the guest runs, or eject it. Present only
        // on profiles that boot the tools drive (qemu-catalog's TOOLS_CD_ARGS) —
        // callers feature-test. The worker writes the bytes into MEMFS and drives
        // an acknowledged HMP `eject -f`/`change` sequence over the monitor.
        // insertCd takes buffer ownership (it's transferred to the worker) per
        // the contract.
        ...(config.opticalDrive
          ? {
              insertCd(image: ArrayBuffer) {
                return mediaOps.enqueue(() => requestMediaOp("insert-cd", image));
              },
              ejectCd() {
                return mediaOps.enqueue(() => requestMediaOp("eject-cd"));
              },
            }
          : {}),
        // Verification hook (backend-types contract, optional): does the guest
        // clipboard hub currently show OUR peer as owner — i.e. did a
        // browser→guest clipboard push land? Proves the browser→hub half without
        // a GUI guest. Resolves false when clipboard isn't enabled.
        clipboardOwnsProbe() {
          if (!config.clipboard || workerError) return Promise.resolve(false);
          const id = ++clipProbeSeq;
          return new Promise<boolean>((resolve) => {
            pendingClipProbes.set(id, resolve);
            worker.postMessage({ type: "clip-owns", id });
          });
        },
        pause() {
          if (!lifetime.isActive()) return;
          worker.postMessage({ type: "pause" });
        },
        resume() {
          if (!lifetime.isActive()) return;
          worker.postMessage({ type: "resume" });
        },
        reset() {
          if (!lifetime.isActive()) return;
          worker.postMessage({ type: "reset" });
        },
        async saveState() {
          if (!lifetime.isActive()) throw new Error("QEMU VM destroyed");
          if (workerError) throw new Error(workerError);
          const id = ++saveSeq;
          const result = await lifetime.returned(
            new Promise<SaveResult>((resolve) => {
              pendingSaves.set(id, resolve);
              worker.postMessage({ type: "save", id });
            }),
          );
          if (result.error) throw new Error(result.error);
          return new Blob([result.buf as ArrayBuffer]);
        },
        // Persistent HDA overlay (CBHD). Omitted for profiles without a hard disk
        // (native Buildroot rootfs, fda/cdrom-only derived guests) — the manager
        // feature-tests saveDisk.
        ...(config.media?.kind === "hda"
          ? {
              async saveDisk() {
                if (!lifetime.isActive()) throw new Error("QEMU VM destroyed");
                if (workerError) throw new Error(workerError);
                const id = ++diskSaveSeq;
                const result = await lifetime.returned(
                  new Promise<SaveDiskResult>((resolve) => {
                    pendingDiskSaves.set(id, resolve);
                    worker.postMessage({ type: "save-disk", id });
                  }),
                );
                if (result.error) throw new Error(result.error);
                if (!result.buf || result.buf.byteLength === 0) return new Blob([]);
                return new Blob([result.buf]);
              },
            }
          : {}),
        destroy() {
          images.length = 0;
          return lifetime.close(teardown);
        },
      };
    } catch (error) {
      try {
        await lifetime.close(teardown);
      } catch (cleanup) {
        if (cleanup !== error)
          throw new AggregateError([error, cleanup], "qemu boot and cleanup failed");
      }
      throw error;
    }
  },
};
