import type {
  V86BusValue,
  V86CanvasCapability,
  V86ConfigRecord,
  V86DiskState,
  V86DownloadProgress,
  V86Emulator,
  V86EmulatorConfig,
  V86Frame,
  V86WorkerHost,
} from "../../../sdk/platform/vendors/v86-worker-host.ts";

// v86-worker.js — runs the whole V86 (x86) emulator OFF the main thread.
//
// This is a CLASSIC worker (no `type:"module"`) because vendored
// `vendor/v86/libv86.js` is a classic script loaded by the platform adapter.
// The host (`backends/v86.ts`) keeps the real canvas, pointer lock and input
// capture; this worker owns the emulator core and ships closed pixel values to
// the host. The heavy x86 emulation +
// VGA compositing therefore never touch the main thread — dragging desktop
// windows stays smooth while a guest is busy (the point of issue #280).
//
// v86's own KeyboardAdapter/MouseAdapter bind page listeners we can't deliver
// into a worker, so they're disabled (`disable_keyboard`/`disable_mouse`); the
// host translates input and we forward it straight to the emulator bus /
// `keyboard_send_scancodes`. The SpeakerAdapter needs page audio (absent in
// workers) so it stays disabled (`disable_speaker`); SB16/PC-speaker bus
// events are mirrored to the host's v86-audio-bridge instead (#727).
//
// The platform adapter provides the ScreenAdapter's closed rendering surface
// and container. Passing `use_graphical_text:true` makes VGA text mode render
// onto that surface (mode 2, font-blitted) instead of a text-only path.

// Only `import type` may appear above. A classic worker cannot contain a
// runtime `import` declaration ("Cannot use import statement outside a module"
// — every v86 VM start blue-screened on that from #971 until this), and this
// one is also a BLOB worker, so a relative specifier could not resolve even in
// a module. The page sends the adapter's absolute URL in `init` and it is
// loaded dynamically before any message is handled.
let v86Host: V86WorkerHost | undefined;
let hostReady: Promise<void> | null = null;
function loadHost(hostUrl: string): Promise<void> {
  hostReady ??= import(hostUrl).then((namespace: unknown) => {
    if (
      namespace === null ||
      typeof namespace !== "object" ||
      !("installV86WorkerHost" in namespace) ||
      typeof namespace.installV86WorkerHost !== "function"
    ) {
      throw new TypeError("Missing installV86WorkerHost worker entry point");
    }
    // The page selects our pinned host module; retain its factory and result
    // after checking the runtime entry point rather than trusting import's any.
    const install = namespace.installV86WorkerHost as () => V86WorkerHost;
    v86Host = install();
  });
  return hostReady;
}

interface V86ProfileConfig extends V86ConfigRecord {
  readonly net_device_type?: string;
  readonly pc_vfs_9p?: boolean;
  readonly pc_vfs_9p_extra?: boolean | { readonly mount_tag?: string };
  readonly virtio_serial?: boolean;
  readonly ctlVsock?: boolean;
}
interface InitMessage {
  readonly type: "init";
  /** Absolute URL of sdk/platform/vendors/v86-worker-host.ts (see `loadHost`). */
  readonly hostUrl: string;
  readonly libv86Url: string;
  readonly wasmPath: string;
  readonly biosUrl: string;
  readonly vgaBiosUrl: string;
  readonly width: number;
  readonly height: number;
  readonly config: V86ProfileConfig;
  readonly savedState?: ArrayBuffer;
  readonly diskOverlayState?: V86DiskState | null;
}
interface ScancodesMessage {
  readonly type: "scancodes";
  readonly codes: readonly number[];
}
interface MouseDeltaMessage {
  readonly type: "mouse-delta";
  readonly dx: number;
  readonly dy: number;
}
interface PointerLockMessage {
  readonly type: "mouse-pointer-lock";
  readonly on: boolean;
}
interface MouseButtonMessage {
  readonly type: "mouse-button";
  readonly buttons: number;
}
interface MouseAbsoluteMessage {
  readonly type: "mouse-abs";
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface MouseWheelMessage {
  readonly type: "mouse-wheel";
  readonly delta: number;
}
interface NetReceiveMessage {
  readonly type: "net-recv";
  readonly frame: Uint8Array;
}
interface SerialInMessage {
  readonly type: "serial-in";
  readonly uart: number;
  readonly data: Uint8Array;
}
interface VirtualSerialInMessage {
  readonly type: "vserial-in";
  readonly port: number;
  readonly data: Uint8Array;
}
interface AudioSendMessage {
  readonly type: "audio-send";
  readonly ev: string;
  readonly data: V86BusValue;
}
interface VsockInMessage {
  readonly type: "vsock-in";
  readonly packet: Uint8Array;
}
interface NinePReplyMessage {
  readonly type: "9p-reply";
  readonly id: number;
  readonly bytes: Uint8Array;
}
interface InsertCdMessage {
  readonly type: "insert-cd";
  readonly id: number;
  readonly data: ArrayBuffer;
}
interface EjectCdMessage {
  readonly type: "eject-cd";
  readonly id: number;
}
interface SaveMessage {
  readonly type: "save";
  readonly id: number;
}
interface SaveDiskMessage {
  readonly type: "save-disk";
  readonly id: number;
}
type WorkerMessage =
  | InitMessage
  | ScancodesMessage
  | MouseDeltaMessage
  | PointerLockMessage
  | MouseButtonMessage
  | MouseAbsoluteMessage
  | MouseWheelMessage
  | NetReceiveMessage
  | SerialInMessage
  | VirtualSerialInMessage
  | AudioSendMessage
  | VsockInMessage
  | NinePReplyMessage
  | InsertCdMessage
  | EjectCdMessage
  | SaveMessage
  | SaveDiskMessage
  | { readonly type: "pause" | "resume" | "reset" | "destroy" };

// ── Emulator lifecycle ──────────────────────────────────────────────────────
let emulator: V86Emulator | null = null;
let surface: V86CanvasCapability | null = null;
// In-flight virtio-9p requests awaiting the host's reply (#428-B): id → the
// device's reply callback. v86's pluggable 9p device (config
// `filesystem.handle9p`) keys its own buffers by 9P tag, so out-of-order
// replies are fine — this map only routes each host reply back to the right
// callback.
const ninepPending = new Map<number, (bytes: Uint8Array) => void>();
let ninepSeq = 0;
// The virtio-console port index that carries the org.qemu.guest_agent.0 named
// data port (#642). Port 0 is the console; port 1 is the agent data port.
const AGENT_PORT = 1;
let shipTimer = 0;
let shipping = false;
let lastW = 0;
let lastH = 0;
let mediaQueue: Promise<void> = Promise.resolve();

function startShipping(v86Host: V86WorkerHost): void {
  const tick = (): void => {
    shipTimer = 0;
    if (!emulator || !surface) return;
    const size = v86Host.canvasSize(surface);
    if (!shipping && size.width > 0 && size.height > 0) {
      shipping = true;
      // Capture copies the surface (unlike a transfer that clears it and
      // breaks v86's incremental dirty-rect drawing).
      v86Host
        .captureFrame(surface)
        .then((frame: V86Frame | null) => {
          if (!frame) return;
          const { width, height, pixels } = frame;
          const resized = width !== lastW || height !== lastH;
          lastW = width;
          lastH = height;
          self.postMessage(
            { type: "frame", width, height, pixels, resized },
            { transfer: [pixels.buffer] },
          );
        })
        .catch(() => {})
        .finally(() => {
          shipping = false;
        });
    }
    shipTimer = setTimeout(tick, 1000 / 60);
  };
  if (!shipTimer) shipTimer = setTimeout(tick, 1000 / 60);
}

async function runCdMediaOp(m: InsertCdMessage | EjectCdMessage): Promise<void> {
  // Hot-swap removable media (#435). v86 always builds the IDE secondary
  // master as an ATAPI cdrom (empty when no `cdrom` config), so set_cdrom /
  // eject_cdrom work on ANY x86 guest. BUT restoring a save-state re-points
  // `cpu.devices.cdrom` to undefined in the normal secondary-cdrom layout
  // (v86 only re-derives that pointer for the rare primary-master-cdrom
  // case), while the ATAPI drive itself survives the snapshot — so re-point
  // it at the secondary master before the public API dereferences it, or a
  // restored guest would throw on insert/eject.
  const cpu = emulator?.v86?.cpu;
  if (cpu?.devices && !cpu.devices.cdrom && cpu.devices.ide?.secondary?.master) {
    cpu.devices.cdrom = cpu.devices.ide.secondary.master;
  }
  if (!emulator) throw new Error("v86 is not running");
  if (m.type === "insert-cd") {
    emulator.eject_cdrom();
    // v86's Ca() requires an ArrayBuffer (not a typed-array view); the
    // host transfers one in as m.data.
    await emulator.set_cdrom({ buffer: m.data });
  } else {
    emulator.eject_cdrom();
  }
}

function enqueueMediaOp(m: InsertCdMessage | EjectCdMessage): void {
  const run = mediaQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        await runCdMediaOp(m);
        self.postMessage({ type: "media-result", id: m.id });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        self.postMessage({ type: "worker-log", message: m.type + " failed: " + message });
        self.postMessage({ type: "media-result", id: m.id, error: message });
      }
    });
  mediaQueue = run.catch(() => undefined);
}

// No message is handled before the adapter has loaded. `init` is first and
// carries its URL; everything after it waits on the same promise, and `.then`
// callbacks run in registration order, so message order is preserved. Handlers
// still run concurrently afterwards, exactly as before — a long await in one
// (a state save) must not hold up input.
self.onmessage = (e: MessageEvent<WorkerMessage>): void => {
  const m = e.data;
  const ready = m.type === "init" ? loadHost(m.hostUrl) : (hostReady ?? Promise.resolve());
  void ready.then(
    () => {
      if (v86Host) void handleMessage(m, v86Host);
    },
    (error: unknown) => {
      self.postMessage({
        type: "error",
        message:
          "v86 worker host failed to load: " +
          String(
            error !== null &&
              (typeof error === "object" || typeof error === "function") &&
              "message" in error
              ? (error.message ?? error)
              : error,
          ),
      });
    },
  );
};

// The host is installed once by the cached loader. Before init, messages have
// no host and are ignored by the outer owner; admitted work keeps that host.
async function handleMessage(m: WorkerMessage, v86Host: V86WorkerHost): Promise<void> {
  switch (m.type) {
    case "init": {
      try {
        // Force no-referrer on v86's image fetches. The OS images stream from
        // i.copy.sh, whose CDN hotlink-guard 403s any request that carries a
        // Referer. On the main thread index.html's <meta name="referrer"
        // content="no-referrer"> handled this, but a worker's fetches don't
        // inherit it — so wrap fetch before loading the vendored runtime.
        const _fetch = self.fetch.bind(self);
        self.fetch = (input, opts = {}) =>
          _fetch(input, { referrerPolicy: "no-referrer", ...opts });
        await v86Host.loadV86(m.libv86Url);
        surface = v86Host.createCanvas(m.width || 720, m.height || 400);
        const container = v86Host.createScreenContainer(surface);
        // Give every guest a NIC so it can attach to the vnet virtual LAN. The
        // catalog carries a per-profile hint as `net_device_type` (e.g.
        // "virtio"); default to a ne2k otherwise. We omit any `relay_url`, so
        // v86 builds the NIC but no built-in relay — frames flow over the
        // net0-send/net0-receive bus to the host, which bridges them onto vnet.
        const {
          net_device_type,
          pc_vfs_9p,
          pc_vfs_9p_extra,
          virtio_serial,
          ctlVsock,
          ...restConfig
        } = m.config;
        // Forward every raw 9P T-message frame from a guest virtio-9p device to
        // the host (where pc's shared 9P server + VFS live), tagging it with the
        // device index `dev` so the host routes it to the right per-device
        // bridge/cid. The reply arrives async (the device matches buffers by 9P
        // tag); `id` is unique across devices, so the reply needs no `dev`.
        const makeHandle9p =
          (dev: number) =>
          (bytes: Uint8Array, reply: (bytes: Uint8Array) => void): void => {
            const id = ++ninepSeq;
            ninepPending.set(id, reply);
            // `bytes` is a fresh copy the device made out of the virtqueue, so
            // transferring its buffer is safe.
            self.postMessage({ type: "9p-request", dev, id, bytes }, { transfer: [bytes.buffer] });
          };
        // pc VFS as the PRIMARY virtio-9p device (#428-B): v86's shipped bundle
        // has a pluggable 9p device — config `filesystem: { handle9p }`. The
        // guest mounts with
        //   mount -t 9p -o trans=virtio,version=9p2000.L host9p /mnt/yore
        // ("host9p" is the default mount tag) — no NIC or DHCP needed. Mutually
        // exclusive with a `filesystem` in the profile config (this builds the
        // one primary virtio-9p device; fs9p-rooted profiles use pc_vfs_9p_extra
        // below instead).
        const fs9pConfig = pc_vfs_9p ? { filesystem: { handle9p: makeHandle9p(0) } } : {};
        // pc VFS as an ADDITIONAL virtio-9p device (#643) for a guest that
        // already roots on its own 9p filesystem (e.g. Arch's internal fs9p):
        // our patched libv86 supports multiple virtio-9p devices, each on its
        // own PCI slot + mount tag. The guest mounts it as a second 9p with a
        // distinct tag (default "yorevfs"):
        //   mount -t 9p -o trans=virtio,version=9p2000.L yorevfs /mnt/yore
        const extraTag = pc_vfs_9p_extra
          ? (typeof pc_vfs_9p_extra === "object" && pc_vfs_9p_extra.mount_tag) || "yorevfs"
          : null;
        const extra9pConfig = extraTag
          ? { extra_filesystems: [{ handle9p: makeHandle9p(1), mount_tag: extraTag }] }
          : {};
        // Multiport virtio-serial with named ports (#642): expose a data port
        // named `org.qemu.guest_agent.0` (index AGENT_PORT) alongside a console
        // port, so stock qemu-ga binds its canonical channel
        // (/dev/virtio-ports/org.qemu.guest_agent.0) with zero UART bridging.
        // isa-serial COM2 stays emulated as a fallback transport regardless.
        const virtioConsoleConfig = virtio_serial
          ? { virtio_console: { ports: [{ console: true }, { name: "org.qemu.guest_agent.0" }] } }
          : {};
        // virtio-vsock /Ctl (#708): the patched libv86's VirtioVsock is a dumb
        // packet pipe (guest cid 3); the whole STREAM protocol runs host-side
        // in VsockMux — the same split as the qemu backend's C device.
        const vsockConfig = ctlVsock ? { virtio_vsock: true } : {};
        // Restore a saved snapshot via the `initial_state` config option (not a
        // manual `restore_state` after construction). The V86 constructor
        // instantiates its wasm ASYNCHRONOUSLY — `emulator.v86` isn't set until
        // the wasm finishes loading — so calling `emulator.restore_state()`
        // right after `new V86()` hits `this.v86.restore_state` on an undefined
        // `this.v86` ("Cannot read properties of undefined (reading
        // 'restore_state')"), and every saved-state boot fails. Passing the
        // snapshot as `initial_state` lets v86 restore it (and autostart) inside
        // its own post-wasm-load init, race-free.
        //
        // Persistent disk overlay: when the host sends `diskOverlayState` (the
        // libv86 async-buffer get_state shape), delay autostart so we can
        // buffer.set_state() after the HDA exists, then run(). A RAM snapshot
        // may already embed dirties; re-applying the durable overlay wins so a
        // discarded snapshot (hardware Settings change) still keeps the disk.
        const diskOverlayState = m.diskOverlayState;
        const delayStart = !!diskOverlayState;
        const emulatorConfig: V86EmulatorConfig = {
          wasm_path: m.wasmPath,
          bios: { url: m.biosUrl },
          vga_bios: { url: m.vgaBiosUrl },
          screen: { container, use_graphical_text: true },
          disable_keyboard: true,
          disable_mouse: true,
          disable_speaker: true,
          net_device: { type: net_device_type || "ne2k" },
          autostart: !delayStart,
          ...(m.savedState ? { initial_state: { buffer: m.savedState } } : {}),
          ...restConfig,
          // Last so the deliberate pc_vfs_9p flag wins over any (vestigial)
          // `filesystem` key still in the profile config.
          ...fs9pConfig,
          ...extra9pConfig,
          ...virtioConsoleConfig,
          ...vsockConfig,
        };
        emulator = v86Host.createEmulator(emulatorConfig);
        // Forward guest NIC frames to the host (which bridges them onto vnet).
        // COPY the frame instead of transferring its buffer: v86's ne2k hands
        // the "net0-send" listener a Uint8Array that — on the path without
        // `mac_address_in_state` — is `this.memory.subarray(...)`, i.e. a view
        // directly into the emulator's wasm heap (libv86.js:409). Transferring
        // `frame.buffer` would then detach the ENTIRE emulator memory, and the
        // next packet throws "Cannot perform Construct on a detached
        // ArrayBuffer" off that same line (and the VM is dead). Frames are tiny
        // (≤ MTU), so a structured-clone copy is cheap and always safe.
        emulator.add_listener("net0-send", (frame) => {
          self.postMessage({ type: "net-send", frame: new Uint8Array(frame) });
        });
        // Audio bus mirror (#727): the SB16 + PC-speaker devices are fully
        // emulated HERE, but v86's own SpeakerAdapter is a no-op in a worker
        // worker-runtime guard) — forward their bus events to the host's
        // v86-audio-bridge. dac-send-data's [left, right] Float32Arrays are
        // fresh JS-heap blocks the SB16 itself marks transferable (NOT wasm
        // heap views like net0-send's frames), so transferring is safe.
        emulator.add_listener("dac-send-data", (d) => {
          self.postMessage(
            { type: "audio", ev: "dac-send-data", data: d },
            { transfer: [d[0].buffer, d[1].buffer] },
          );
        });
        for (const ev of [
          "dac-enable",
          "dac-disable",
          "dac-tell-sampling-rate",
          "pcspeaker-enable",
          "pcspeaker-disable",
          "pcspeaker-update",
        ]) {
          emulator.add_listener(ev, (data) => {
            self.postMessage({ type: "audio", ev, data });
          });
        }
        // Disk activity LEDs (#751 follow-through): IDE bus already reports
        // transfer completion. Normal gallery layout — channel 0 = hda, channel
        // 1 = secondary ATAPI CD. Prefer *-end (one pulse per transfer).
        const ideKind = (ch: number | undefined): "hdd" | "cdrom" | null =>
          ch === 1 ? "cdrom" : ch === 0 ? "hdd" : null;
        const idePulse = (data: readonly [number] | null | undefined): void => {
          const kind = ideKind(data?.[0]);
          if (!kind) return;
          self.postMessage({
            type: "disk-activity",
            kind,
            id: kind === "hdd" ? "root" : "cdrom",
          });
        };
        emulator.add_listener("ide-read-end", idePulse);
        emulator.add_listener("ide-write-end", idePulse);
        // Seamless (absolute) mouse (#727): v86's vmware device (I/O port
        // 0x5658) raises this whenever the guest's vmmouse driver toggles the
        // absolute protocol. Mirror it to the host so it switches between
        // pointer-lock capture (relative PS/2) and 1:1 absolute tracking with no
        // static profile flag — a guest that enables vmmouse only once its GUI
        // starts flips this mid-session.
        emulator.add_listener("vmware-absolute-mouse", (on) => {
          self.postMessage({ type: "mouse-abs-mode", on: !!on });
        });
        // Guest→host raw vsock packets (#708). The device copies each packet
        // out of the virtqueue into a fresh Uint8Array — transfer is safe.
        if (ctlVsock) {
          emulator.add_listener("virtio-vsock-tx", (packet) => {
            self.postMessage({ type: "vsock-out", packet }, { transfer: [packet.buffer] });
          });
        }
        // Expose UART 1 (COM2, guest /dev/ttyS1) to the host as a byte channel
        // — the qemu-guest-agent transport (#436). v86 raises one bus event
        // per OUTPUT byte; batch a burst into a single "serial-out" message
        // via a macrotask flush so a JSON response line doesn't cost hundreds
        // of postMessages. COM1 stays untouched for a guest serial console.
        {
          const uart = 1;
          let buf: number[] = [];
          let flushTimer = 0;
          emulator.add_listener(`serial${String(uart)}-output-byte`, (byte) => {
            if (typeof byte !== "number") throw new Error("Invalid v86 serial output byte");
            buf.push(byte);
            if (!flushTimer) {
              flushTimer = setTimeout(() => {
                flushTimer = 0;
                const data = Uint8Array.from(buf);
                buf = [];
                self.postMessage({ type: "serial-out", uart, data }, { transfer: [data.buffer] });
              }, 0);
            }
          });
        }
        // Multiport virtio-serial (#642): relay guest→host bytes on the named
        // org.qemu.guest_agent.0 port to the host as `vserial-out`. Unlike the
        // per-byte UART event, the virtio-console device delivers a whole
        // written chunk per event, so no batching is needed — forward each
        // chunk (copied so transferring its buffer can't detach anything).
        if (virtio_serial) {
          emulator.add_listener(`virtio-console${String(AGENT_PORT)}-output-bytes`, (bytes) => {
            if (!(bytes instanceof Uint8Array)) throw new Error("Invalid v86 console output bytes");
            const data = new Uint8Array(bytes);
            self.postMessage(
              { type: "vserial-out", port: AGENT_PORT, data },
              { transfer: [data.buffer] },
            );
          });
        }
        // Boot asset-download progress → host (the BootProgress seam, #428-A).
        // v86 emits `download-progress` per fetched asset (wasm/BIOS/OS image)
        // with per-file loaded/total, and `emulator-loaded` once the guest has
        // finished loading + autostarted. The OS image is the slow one on a
        // real Linux profile (streamed from i.copy.sh); this lets the manager
        // show a live percentage in the VM window instead of a blank canvas.
        // Registered right after construction — the fetches happen async in
        // v86's post-wasm init, so no event is missed. `download-error` is
        // logged (a COEP-blocked / 403 image surfaces here).
        emulator.add_listener("download-progress", (e) => {
          self.postMessage({
            type: "download-progress",
            loaded: e.loaded || 0,
            total: e.lengthComputable ? e.total : undefined,
            fileName: e.file_name,
          });
        });
        emulator.add_listener("download-error", (e: V86DownloadProgress | null | undefined) => {
          self.postMessage({
            type: "worker-log",
            message: "download-error: " + (e?.file_name || ""),
          });
        });
        emulator.add_listener("emulator-loaded", () => {
          // Saved-state repair (#428-B, same class as the cdrom re-point in
          // insert-cd): a snapshot taken on the pre-pc_vfs_9p config
          // serialized the INTERNAL fs9p device (10 state slots, incl. the
          // whole JS filesystem); restoring it against the pluggable handle9p
          // device positionally assigns fs9p's slot 3 (its VERSION string)
          // into `tag_bufchain`, and the first 9P request after restore would
          // TypeError on a non-Map. Normalize it back to a Map — pending
          // request state from the old device is meaningless here anyway.
          if (pc_vfs_9p) {
            const dev = emulator?.v86?.cpu?.devices?.virtio_9p;
            if (dev?.handle_fn && !(dev.tag_bufchain instanceof Map)) dev.tag_bufchain = new Map();
          }
          // Same normalization for any additional pc-VFS 9p devices (#643).
          for (const dev of emulator?.v86?.cpu?.devices?.virtio_9p_extra || []) {
            if (dev?.handle_fn && !(dev.tag_bufchain instanceof Map)) dev.tag_bufchain = new Map();
          }
          // Apply the durable HDA dirty-block overlay (host-unpacked CBHD →
          // libv86 buffer.set_state shape) before the guest runs.
          if (diskOverlayState) {
            try {
              const buf = emulator?.v86?.cpu?.devices?.ide?.primary?.master?.buffer;
              if (buf?.set_state) buf.set_state(diskOverlayState);
              else
                self.postMessage({
                  type: "worker-log",
                  message: "disk overlay: no HDA buffer to apply",
                });
            } catch (err) {
              self.postMessage({
                type: "worker-log",
                message:
                  "disk overlay apply failed: " +
                  (err instanceof Error ? err.message : String(err)),
              });
            }
            try {
              emulator?.run();
            } catch (err) {
              self.postMessage({
                type: "worker-log",
                message:
                  "disk overlay run() failed: " +
                  (err instanceof Error ? err.message : String(err)),
              });
            }
          }
          self.postMessage({ type: "download-progress", done: true });
        });
        startShipping(v86Host);
        self.postMessage({ type: "ready" });
      } catch (err) {
        self.postMessage({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }
    case "scancodes":
      emulator?.keyboard_send_scancodes(m.codes);
      break;
    case "mouse-delta":
      // v86 expects [dx, -dy] (screen-y is inverted relative to movementY).
      emulator?.bus?.send("mouse-delta", [m.dx, -m.dy]);
      break;
    case "mouse-pointer-lock":
      // Tell the VMware device whether the host pointer is locked so it can
      // switch between absolute queue packets and relative ones (needed when
      // the user Shift+clicks to force relative capture after a broken Tools
      // install leaves seamless mode dead).
      emulator?.bus?.send("mouse-pointer-lock", m.on);
      break;
    case "mouse-button":
      emulator?.bus?.send("mouse-click", m.buttons);
      break;
    case "mouse-abs":
      // Seamless absolute pointer (#727): [x, y, w, h] in canvas CSS px. v86's
      // vmware device (I/O port 0x5658) scales x/w and y/h into the 0..0xFFFF
      // VMMouse range guest-side. The host only sends these once the guest has
      // activated the absolute protocol (see the vmware-absolute-mouse mirror).
      emulator?.bus?.send("mouse-absolute", [m.x, m.y, m.w, m.h]);
      break;
    case "mouse-wheel":
      emulator?.bus?.send("mouse-wheel", [m.delta, 0]);
      break;
    case "net-recv":
      // Host-bridged frame from vnet → feed the guest NIC.
      emulator?.bus?.send("net0-receive", m.frame);
      break;
    case "serial-in":
      // Host→guest serial bytes (the qemu-guest-agent channel, #436).
      emulator?.serial_send_bytes(m.uart, m.data);
      break;
    case "vserial-in":
      // Host→guest bytes on a named virtio-serial port (#642).
      emulator?.bus?.send(`virtio-console${String(m.port)}-input-bytes`, m.data);
      break;
    case "audio-send":
      // Host audio bridge → emulator bus (#727): the SpeakerAdapter handshake
      // ("speaker-has-initialized") and the SB16 DMA pump ("dac-request-data").
      emulator?.bus?.send(m.ev, m.data);
      // A dac-request-data may finish a DMA period, raise the SB16 IRQ, and
      // (with dma_autoinit) immediately reload dma_bytes_left. The guest's
      // IRQ handler has to run before another pull, or the same wave buffer
      // is re-transferred — XP UI clicks then play several times. Host
      // messages are handled while the emulator is idle; run several quanta
      // so the wave driver can pause the DSP (one main_loop is often not
      // enough under a loaded XP guest).
      if (m.ev === "dac-request-data") {
        const core = emulator?.v86;
        if (core) {
          for (let i = 0; i < 4 && core.running && !core.stopping; i++) {
            if (!core.idle) break;
            core.do_tick();
          }
        }
      }
      break;
    case "vsock-in":
      // Host→guest raw vsock packet from the VsockMux (#708).
      emulator?.bus?.send("virtio-vsock-rx", m.packet);
      break;
    case "9p-reply": {
      // Host's R-message for a forwarded virtio-9p request (#428-B).
      const reply = ninepPending.get(m.id);
      ninepPending.delete(m.id);
      reply?.(m.bytes);
      break;
    }
    case "insert-cd":
    case "eject-cd": {
      enqueueMediaOp(m);
      break;
    }
    case "pause":
      emulator?.stop();
      break;
    case "resume":
      emulator?.run();
      break;
    case "reset":
      emulator?.restart();
      break;
    case "save": {
      try {
        if (!emulator) throw new Error("v86 is not running");
        const buf = await emulator.save_state();
        self.postMessage({ type: "save-result", id: m.id, buf }, { transfer: [buf] });
      } catch (err) {
        self.postMessage({
          type: "save-result",
          id: m.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }
    case "save-disk": {
      // Sparse dirty blocks from the async HDA buffer (ya/za/Ba.get_state).
      // Host packs them into CBHD. Sync whole-buffer disks (z) return a
      // different shape — host's packFromV86State skips those as empty.
      try {
        const buf = emulator?.v86?.cpu?.devices?.ide?.primary?.master?.buffer;
        const state = buf?.get_state ? buf.get_state() : null;
        self.postMessage({ type: "save-disk-result", id: m.id, state });
      } catch (err) {
        self.postMessage({
          type: "save-disk-result",
          id: m.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }
    case "destroy":
      if (shipTimer) clearTimeout(shipTimer);
      shipTimer = 0;
      try {
        emulator?.stop();
        emulator?.destroy?.();
      } catch {}
      emulator = null;
      self.postMessage({ type: "destroyed" });
      break;
  }
}
