// v86-worker.js — runs the whole V86 (x86) emulator OFF the main thread.
//
// This is a CLASSIC worker (no `type:"module"`) because vendored
// `vendor/v86/libv86.js` is a classic script that registers `self.V86` under
// `importScripts` (it sniffs `typeof importScripts`). The host
// (`backends/v86.ts`) keeps the real <canvas>, pointer lock and input capture;
// this worker owns the emulator core and renders into an OffscreenCanvas, then
// ships each frame to the host as an ImageBitmap. The heavy x86 emulation +
// VGA compositing therefore never touch the main thread — dragging desktop
// windows stays smooth while a guest is busy (the point of issue #280).
//
// v86's own KeyboardAdapter/MouseAdapter bind DOM listeners we can't deliver
// into a worker, so they're disabled (`disable_keyboard`/`disable_mouse`); the
// host translates input and we forward it straight to the emulator bus /
// `keyboard_send_scancodes`. The SpeakerAdapter needs an AudioContext (absent
// in workers) so it stays disabled (`disable_speaker`); SB16/PC-speaker bus
// events are mirrored to the host's v86-audio-bridge instead (#727).
//
// v86's ScreenAdapter expects a DOM container + canvas. We satisfy it with a
// tiny fake-DOM shim wrapping a real OffscreenCanvas (which supports the 2D
// context + getImageData/putImageData the adapter actually uses). Passing
// `use_graphical_text:true` makes VGA *text* mode render onto the canvas (mode
// 2, font-blitted) instead of a DOM <div>, so boot/DOS text shows too.
//
// @ts-nocheck — classic worker with intentional fake-DOM globals (self.window,
// self.document, importScripts, self.V86) that don't typecheck against the DOM
// lib; same pattern as js/kernel/wasi/wasi-worker.js.

"use strict";

// Surface worker-side errors (v86 internals, async rejections) to the host so
// they aren't swallowed silently in the worker scope.
self.addEventListener("error", (ev) => {
  self.postMessage({ type: "worker-log", message: "error: " + (ev.message || ev) });
});
self.addEventListener("unhandledrejection", (ev) => {
  self.postMessage({
    type: "worker-log",
    message: "unhandledrejection: " + (ev.reason?.message || ev.reason),
  });
});

// ── Fake-DOM shims the v86 ScreenAdapter touches in a worker ────────────────
// Only the surface v86 actually reads is provided; everything visual goes to
// the OffscreenCanvas, and layout/scaling is swallowed (the host does CSS fit).
const noop = () => {};
const rectFor = (el) => () => ({
  width: el.width || 0,
  height: el.height || 0,
  left: 0,
  top: 0,
  right: el.width || 0,
  bottom: el.height || 0,
});

/** A fake DOM element (used for the cursor div + text container, never shown). */
function fakeEl() {
  const el = {
    style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    childNodes: [],
    get firstChild() {
      return this.childNodes[0] || null;
    },
    appendChild: noop,
    removeChild: noop,
    replaceChild: noop,
    parentNode: null,
    textContent: "",
    width: 0,
    height: 0,
    addEventListener: noop,
    removeEventListener: noop,
  };
  el.getBoundingClientRect = rectFor(el);
  el.parentNode = { replaceChild: noop };
  return el;
}

/** Wraps a real OffscreenCanvas so v86's adapter can treat it like a DOM canvas. */
function wrapCanvas(offscreen) {
  const style = {};
  const wrap = {
    get width() {
      return offscreen.width;
    },
    set width(v) {
      offscreen.width = v;
    },
    get height() {
      return offscreen.height;
    },
    set height(v) {
      offscreen.height = v;
    },
    style,
    classList: { add: noop, remove: noop },
    getContext: (type, attrs) => offscreen.getContext(type, attrs),
    toDataURL: () => "",
    addEventListener: noop,
    removeEventListener: noop,
    _offscreen: offscreen,
  };
  wrap.getBoundingClientRect = rectFor(wrap);
  return wrap;
}

let canvasWrap = null;
function installShims(offscreen) {
  canvasWrap = wrapCanvas(offscreen);
  const textDiv = fakeEl();
  const container = {
    style: {},
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: offscreen.width,
    offsetHeight: offscreen.height,
    appendChild: noop,
    addEventListener: noop,
    removeEventListener: noop,
    getElementsByTagName: (tag) =>
      tag === "canvas" ? [canvasWrap] : tag === "div" ? [textDiv] : [],
  };

  // requestAnimationFrame drives the adapter's redraw loop; workers lack it.
  let rafId = 1;
  const rafCbs = new Map();
  self.requestAnimationFrame = (cb) => {
    const id = rafId++;
    rafCbs.set(
      id,
      setTimeout(() => {
        rafCbs.delete(id);
        cb(performance.now());
      }, 16),
    );
    return id;
  };
  self.cancelAnimationFrame = (id) => {
    clearTimeout(rafCbs.get(id));
    rafCbs.delete(id);
  };

  // window/document the adapter pokes at (devicePixelRatio, innerWidth/Height,
  // getComputedStyle, pointer lock, createElement for the cursor div, …).
  self.window = self;
  self.devicePixelRatio = 1;
  self.innerWidth = 1024;
  self.innerHeight = 768;
  self.getComputedStyle = () => ({ font: "16px monospace" });
  self.document = {
    pointerLockElement: null,
    body: fakeEl(),
    createElement: (tag) => (tag === "canvas" ? wrapCanvas(new OffscreenCanvas(8, 8)) : fakeEl()),
    getElementById: () => null,
    getElementsByClassName: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    exitPointerLock: noop,
  };

  return container;
}

// ── Emulator lifecycle ──────────────────────────────────────────────────────
let emulator = null;
let offscreen = null;
// In-flight virtio-9p requests awaiting the host's reply (#428-B): id → the
// device's reply callback. v86's pluggable 9p device (config
// `filesystem.handle9p`) keys its own buffers by 9P tag, so out-of-order
// replies are fine — this map only routes each host reply back to the right
// callback.
const ninepPending = new Map();
let ninepSeq = 0;
// The virtio-console port index that carries the org.qemu.guest_agent.0 named
// data port (#642). Port 0 is the console; port 1 is the agent data port.
const AGENT_PORT = 1;
let shipTimer = 0;
let shipping = false;
let lastW = 0;
let lastH = 0;
let mediaQueue = Promise.resolve();

function startShipping() {
  const tick = () => {
    shipTimer = 0;
    if (!emulator || !offscreen) return;
    if (!shipping && offscreen.width > 0 && offscreen.height > 0) {
      shipping = true;
      // createImageBitmap COPIES (unlike transferToImageBitmap, which would
      // clear the canvas and break v86's incremental dirty-rect drawing).
      createImageBitmap(offscreen)
        .then((bitmap) => {
          const resized = bitmap.width !== lastW || bitmap.height !== lastH;
          lastW = bitmap.width;
          lastH = bitmap.height;
          self.postMessage({ type: "frame", bitmap, resized }, [bitmap]);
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

async function runCdMediaOp(m) {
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

function enqueueMediaOp(m) {
  const run = mediaQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        await runCdMediaOp(m);
        self.postMessage({ type: "media-result", id: m.id });
      } catch (err) {
        const message = String(err?.message || err);
        self.postMessage({ type: "worker-log", message: m.type + " failed: " + message });
        self.postMessage({ type: "media-result", id: m.id, error: message });
      }
    });
  mediaQueue = run.catch(() => undefined);
}

self.onmessage = async (e) => {
  const m = e.data;
  switch (m.type) {
    case "init": {
      try {
        // Force no-referrer on v86's image fetches. The OS images stream from
        // i.copy.sh, whose CDN hotlink-guard 403s any request that carries a
        // Referer. On the main thread index.html's <meta name="referrer"
        // content="no-referrer"> handled this, but a worker's fetches don't
        // inherit it — so wrap fetch (before importScripts, so v86 picks it up).
        const _fetch = self.fetch.bind(self);
        self.fetch = (input, opts = {}) =>
          _fetch(input, { referrerPolicy: "no-referrer", ...opts });
        importScripts(m.libv86Url);
        offscreen = new OffscreenCanvas(m.width || 720, m.height || 400);
        const container = installShims(offscreen);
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
        } = m.config || {};
        // Forward every raw 9P T-message frame from a guest virtio-9p device to
        // the host (where pc's shared 9P server + VFS live), tagging it with the
        // device index `dev` so the host routes it to the right per-device
        // bridge/cid. The reply arrives async (the device matches buffers by 9P
        // tag); `id` is unique across devices, so the reply needs no `dev`.
        const makeHandle9p = (dev) => (bytes, reply) => {
          const id = ++ninepSeq;
          ninepPending.set(id, reply);
          // `bytes` is a fresh copy the device made out of the virtqueue, so
          // transferring its buffer is safe.
          self.postMessage({ type: "9p-request", dev, id, bytes }, [bytes.buffer]);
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
        emulator = new self.V86({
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
        });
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
        // (`typeof window` guard) — forward their bus events to the host's
        // v86-audio-bridge. dac-send-data's [left, right] Float32Arrays are
        // fresh JS-heap blocks the SB16 itself marks transferable (NOT wasm
        // heap views like net0-send's frames), so transferring is safe.
        emulator.add_listener("dac-send-data", (d) => {
          self.postMessage({ type: "audio", ev: "dac-send-data", data: d }, [
            d[0].buffer,
            d[1].buffer,
          ]);
        });
        for (const ev of [
          "dac-enable",
          "dac-disable",
          "dac-tell-sampling-rate",
          "pcspeaker-enable",
          "pcspeaker-disable",
          "pcspeaker-update",
        ]) {
          emulator.add_listener(ev, (data) => self.postMessage({ type: "audio", ev, data }));
        }
        // Disk activity LEDs (#751 follow-through): IDE bus already reports
        // transfer completion. Normal gallery layout — channel 0 = hda, channel
        // 1 = secondary ATAPI CD. Prefer *-end (one pulse per transfer).
        const ideKind = (ch) => (ch === 1 ? "cdrom" : ch === 0 ? "hdd" : null);
        const idePulse = (data) => {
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
            self.postMessage({ type: "vsock-out", packet }, [packet.buffer]);
          });
        }
        // Expose UART 1 (COM2, guest /dev/ttyS1) to the host as a byte channel
        // — the qemu-guest-agent transport (#436). v86 raises one bus event
        // per OUTPUT byte; batch a burst into a single "serial-out" message
        // via a macrotask flush so a JSON response line doesn't cost hundreds
        // of postMessages. COM1 stays untouched for a guest serial console.
        {
          const uart = 1;
          let buf = [];
          let flushTimer = 0;
          emulator.add_listener(`serial${uart}-output-byte`, (byte) => {
            buf.push(byte);
            if (!flushTimer) {
              flushTimer = setTimeout(() => {
                flushTimer = 0;
                const data = Uint8Array.from(buf);
                buf = [];
                self.postMessage({ type: "serial-out", uart, data }, [data.buffer]);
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
          emulator.add_listener(`virtio-console${AGENT_PORT}-output-bytes`, (bytes) => {
            const data = new Uint8Array(bytes);
            self.postMessage({ type: "vserial-out", port: AGENT_PORT, data }, [data.buffer]);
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
        emulator.add_listener("download-error", (e) => {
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
                message: "disk overlay apply failed: " + (err?.message || err),
              });
            }
            try {
              emulator.run();
            } catch (err) {
              self.postMessage({
                type: "worker-log",
                message: "disk overlay run() failed: " + (err?.message || err),
              });
            }
          }
          self.postMessage({ type: "download-progress", done: true });
        });
        startShipping();
        self.postMessage({ type: "ready" });
      } catch (err) {
        self.postMessage({ type: "error", message: String(err?.message || err) });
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
      emulator?.bus?.send("mouse-pointer-lock", !!m.on);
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
      emulator?.bus?.send(`virtio-console${m.port}-input-bytes`, m.data);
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
        const buf = await emulator.save_state();
        self.postMessage({ type: "save-result", id: m.id, buf }, [buf]);
      } catch (err) {
        self.postMessage({
          type: "save-result",
          id: m.id,
          error: String(err?.message || err),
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
          error: String(err?.message || err),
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
};
