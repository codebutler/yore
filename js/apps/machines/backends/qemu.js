// qemu.js — the QEMU (wasm) backend: modern x86_64 guests via a vendored
// build of ktock/qemu-wasm (QEMU 8.2 + wasm TCG), running OFF the main thread
// (#428-C).
//
// The engine (qemu-system-x86_64.{js,wasm,worker.js}), BIOS roms, and the
// busybox guest image are vendored under vendor/qemu/ (like doom/scummvm)
// and load lazily by URL on first boot — nothing is fetched until a qemu
// profile starts. The emulator itself is instantiated inside a module worker
// (qemu-worker.js); QEMU's main() then runs on a nested worker pthread
// (-sPROXY_TO_PTHREAD), so this host module only blits frames and forwards
// input — the v86.js shape exactly.
//
// Display comes from the vendored `-display wasm` backend patch
// (vendor/qemu/wasm-display.patch): the worker polls the guest framebuffer
// and ships ImageBitmaps; input goes back as QKeyCode names + PS/2-style
// relative mouse (pointer lock, VirtualBox-style capture). Save-state rides
// QEMU file migration (worker "save" round-trip); restore boots with
// `-incoming`. Snapshots are engine-version-bound — an incompatible snapshot
// makes QEMU exit during construction, which surfaces as a boot rejection
// (the contract's required "reject cleanly" path).
//
// exclusive:false — each boot imports a fresh ES6 module instance inside its
// own worker (no shared classic-glue globals), so several QEMU guests can run
// at once, and no emscripten-slot is needed.
import { createV86NetworkStream } from "../../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../vnet/index.js";
import { getInstalledImage, imageName } from "../image-store.ts";
import { createDiskWatchdog } from "./qemu-disk-watchdog.js";
import { MONITOR_CHR_SLOT, QEMU_PROFILES } from "./qemu-catalog.js";
import { qcodeForKeyEvent } from "./qemu-keymap.js";
import { mountGuestScreen } from "./screen.js";
import { createNetBridge } from "./v86-net-bridge.js";
import { createSerialBridge } from "./v86-serial-bridge.js";

/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

const MB = 1024 * 1024;
const MEMORY_CHOICES = [256, 512, 1024].map((n) => n * MB);

// Lazy-disk stall watchdog: the worker brackets every blocking lazy-disk
// fetch with "disk-fetch" trace posts, and postMessage enqueues synchronously,
// so the "start" event reaches the host even when the Atomics.wait right after
// it never wakes (a stalled part parks the worker thread). A blocking fetch
// left open for DISK_STALL_MS = the thread is wedged on that exact part URL —
// surface it in the status bar instead of the silent half-drawn-frame freeze
// this replaced. 5s is well clear of any real cold-boot part fetch (no false
// positives) and well below the bridge's own per-attempt abort
// (DISK_FETCH_TIMEOUT_MS, 20s in qemu-worker.js) — the banner names the wedged
// part while it's still wedged, then clears when the abort/retry/ok lands.
// The verdict logic lives in qemu-disk-watchdog.js (pure, bun-tested).
const DISK_STALL_MS = 5000;

// `-monitor none` (BASE_ARGS) suppresses QEMU's default monitor on every
// profile. We DROP that pair and supply a wasm-chardev human monitor instead
// (the Debug Console) — an explicit swap, not a reliance on QEMU's
// multi-`-monitor` semantics.
/** @param {string[]} args @returns {string[]} */
function withoutMonitorNone(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-monitor" && args[i + 1] === "none") {
      i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

// Distinct MACs per booted qemu guest, in the project's 52:54:00:cb:01:NN
// range (v86 owns 52:54:00:cb:00:NN) — one for the guest NIC, one for its
// vnet tap port, so two running VMs never collide on the bridge. Module-level
// on purpose: a shared allocation counter, like v86.js's nextMacByte.
let nextMacByte = 0x10;
function nextMac() {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:01:${n.toString(16).padStart(2, "0")}`;
}

// Vendored asset URLs resolved against THIS module (correct whatever the
// document base / pr-preview subpath) — the v86 pattern. The worker fetches
// them itself.
const vendorUrl = (name) => new URL(`../../../../vendor/qemu/${name}`, import.meta.url).href;

/** @type {Backend} */
export const qemuBackend = {
  id: "qemu",
  label: "QEMU (x86-64 PC)",
  exclusive: false,
  catalog() {
    return QEMU_PROFILES;
  },
  imageAssets(profile) {
    // The derived x86 profiles' lazy (part-streamed) boot medium — the
    // manager pre-downloads it into the machines image store (#605); boot()
    // below hands the stored Blob to the worker, which serves guest disk
    // reads via FileReaderSync instead of the sync network-fetch bridge.
    const m = /** @type {any} */ (profile.config).media;
    if (!m?.lazy || !m.url || !m.size || !m.chunkSize) return [];
    return [{ url: m.url, size: m.size, chunkSize: m.chunkSize, name: imageName(m.url) }];
  },
  settingsFields(profile) {
    const c = /** @type {{ memoryBytes?: number }} */ (profile.config);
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
  async boot(container, profile, savedState, onProgress) {
    const config = /** @type {any} */ (profile.config);

    // Everything the guest needs is vendored — hand the worker same-origin
    // URLs; it fetches lazily (the engine wasm streams straight into
    // WebAssembly compilation).
    /** @type {Record<string, string>} */
    const files = {};
    for (const name of [...config.engineFiles, ...config.pack]) {
      files[name] = vendorUrl(name);
    }

    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 400;
    canvas.tabIndex = 0;
    const screen = mountGuestScreen(container, canvas);
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));

    const worker = new Worker(new URL("./qemu-worker.js", import.meta.url), {
      type: "module",
    });

    // vnet bridge (profiles with `net: true`): the emulated NIC lives in the
    // worker (the -netdev wasm ring seam), so guest→host frames arrive as
    // "net-send" messages and host→guest frames go back as "net-recv" — the
    // exact v86 shape, so the bridge + tcpip stream helper are shared.
    const netBridge = config.net ? createNetBridge(worker) : null;

    // qemu-guest-agent channel (profiles with `guestAgent: true`): chardev
    // slot 0 ↔ the guest's org.qemu.guest_agent.0 virtio-serial port. The
    // worker speaks the v86 serial-bridge message shape with `uart` ≡ slot,
    // so the shared bridge + js/guest-agent/qga.js client work unchanged.
    const gaBridge = config.guestAgent ? createSerialBridge(worker, 0) : null;

    // Debug Console: the QEMU human monitor on the top wasm-chardev slot,
    // always attached and exposed to the manager as VmHandle.monitor. The
    // manager keeps the console panel hidden until the user opens it from the
    // toolbar — but the monitor is always live, so a guest that wedges can be
    // inspected on the spot (you can't attach a monitor to an already-frozen
    // guest after the fact). An idle monitor emits no bytes, so this is free.
    const monBridge = createSerialBridge(worker, MONITOR_CHR_SLOT);

    let bootResolve, bootReject;
    const booted = new Promise((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });

    /** @type {Map<number, (v: any) => void>} */
    const pendingSaves = new Map();
    let saveSeq = 0;
    /** @type {Map<number, (v: boolean) => void>} */
    const pendingClipProbes = new Map();
    let clipProbeSeq = 0;

    // Stall verdicts from the disk-fetch trace (see DISK_STALL_MS above).
    const diskWatchdog = createDiskWatchdog({ stallMs: DISK_STALL_MS });

    worker.onmessage = (e) => {
      const m = e.data;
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
          const bmp = m.bitmap;
          if (m.resized && (canvas.width !== bmp.width || canvas.height !== bmp.height)) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          ctx.drawImage(bmp, 0, 0);
          bmp.close();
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
        case "net-send":
          netBridge?.deliver(m.frame);
          break;
        case "disk-error":
          // A lazy-disk part fetch failed (e.g. the image host went away) —
          // surface it in the VM's status bar, not just the console.
          console.error("[qemu]", m.message);
          onProgress?.({ loaded: 0, error: "disk error — image unreachable" });
          break;
        case "disk-fetch": {
          diskWatchdog.onDiskFetch({ phase: m.phase, url: m.url, at: Date.now() });
          // Log the whole trace so a stuck fetch is visible immediately (the
          // Step-0 gap: only retry/error were logged, so a fetch hung in
          // `start` — the exact freeze case — printed nothing). start/ok are
          // debug-level; retry/error are warnings.
          if (m.phase === "start") console.debug(`[qemu] disk fetch → ${m.url}`);
          else if (m.phase === "ok") console.debug(`[qemu] disk fetch ✓ ${m.url} (${m.ms}ms)`);
          else console.warn(`[qemu] disk fetch ${m.phase}: ${m.url}`);
          // ANY disk-fetch arrival while stalled means the worker thread
          // executed past the park (a glacial part finally landed, or a retry
          // advanced) — clear the stall banner via the progress seam.
          if (diskWatchdog.recover()) {
            console.warn("[qemu] worker recovered — disk fetch advanced");
            onProgress?.({ loaded: 0, done: true });
          }
          break;
        }
        case "serial-out":
          if (gaBridge && m.uart === gaBridge.uart) gaBridge.deliver(m.data);
          else if (monBridge && m.uart === monBridge.uart) monBridge.deliver(m.data);
          break;
        case "clip-out":
          // Guest copied text → mirror to the browser clipboard. Best-effort:
          // writeText needs the document focused (the guest canvas is) and can
          // still reject (permissions/headless) — never surface it.
          if (config.clipboard && m.text) {
            navigator.clipboard?.writeText(m.text).catch(() => {});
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
      }
    };

    // The watchdog runs host-side on purpose: it must keep ticking while the
    // WORKER's thread is the thing that parked. Fires once per stall episode
    // (the module latches until a disk-fetch arrival recovers it above).
    const watchdog = setInterval(() => {
      const hit = diskWatchdog.poll(Date.now());
      if (!hit) return;
      console.error(
        `[qemu] emulator worker stalled — blocked on disk fetch ${hit.url} (${Math.round(hit.ageMs / 1000)}s)`,
      );
      onProgress?.({ loaded: 0, error: "emulator stalled on a disk fetch (see console)" });
    }, 1000);

    const memoryBytes = config.memoryBytes ?? 512 * MB;
    const args = [
      "-m",
      `${Math.round(memoryBytes / MB)}M`,
      ...withoutMonitorNone(config.args),
      // Debug Console: the human monitor on a wasm-chardev ring (replacing the
      // stripped `-monitor none`), plus guest-error logging → the worker
      // console. Always on — an idle monitor is free, and it must already be
      // attached when a guest wedges. See MONITOR_CHR_SLOT (qemu-catalog.js).
      "-chardev",
      `wasm,id=mon0,slot=${MONITOR_CHR_SLOT}`,
      "-monitor",
      "chardev:mon0",
      "-d",
      "guest_errors",
      // The NIC pair is appended per boot (not in the catalog argv) so each
      // running guest gets a unique MAC on the shared vnet bridge. romfile=
      // (empty) suppresses the PXE option ROM — efi-virtio.rom isn't in the
      // vendored /pack/ set and nothing netboots; without this QEMU exits at
      // construction ("failed to find romfile").
      ...(config.net
        ? ["-netdev", "wasm,id=n0", "-device", `virtio-net-pci,netdev=n0,mac=${nextMac()},romfile=`]
        : []),
      ...(savedState ? ["-incoming", "file:/state.bin"] : []),
    ];
    /** @type {Transferable[]} */
    const transfer = [];
    let savedBuf = null;
    if (savedState) {
      savedBuf = await savedState.arrayBuffer();
      transfer.push(savedBuf);
    }
    // Downloaded-image swap (#605): a lazy medium already in the machines
    // image store rides into the worker as a Blob (structured clone is a
    // reference to the disk-backed bytes, not a copy); the worker then serves
    // guest disk reads synchronously via FileReaderSync — no network, no
    // Atomics fetch bridge in the hot path. Not installed → the url streams
    // part-by-part exactly as before.
    let media = config.media ?? null;
    if (media?.lazy) {
      try {
        const blob = await getInstalledImage(media.url);
        if (blob) media = { ...media, blob };
      } catch (e) {
        console.warn("[machines] image store read failed — streaming:", e);
      }
    }

    // Chardev ring slots the worker should pump: the monitor slot (always) and
    // the guest-agent slot (0) when the profile has an agent.
    const chrSlots = [...(config.guestAgent ? [gaBridge.uart] : []), monBridge.uart];
    worker.postMessage(
      {
        type: "init",
        engineJs: config.engineJs,
        files,
        pack: config.pack,
        media,
        net: !!config.net,
        chrSlots,
        clip: !!config.clipboard,
        args,
        savedState: savedBuf,
      },
      transfer,
    );

    await booted;

    // ── vnet: bridge the guest NIC onto the virtual LAN (v86.js's shape) ────
    // Bring the LAN up transiently (persist:false) so a VM boot never clobbers
    // the user's saved TCP/IP enabled-preference. Best-effort: a vnet failure
    // degrades to "no network", it must never fail the boot.
    /** @type {{ id: string, detach(): void } | null} */
    let netPort = null;
    if (netBridge) {
      try {
        const stream = createV86NetworkStream(/** @type {any} */ (netBridge.netShim));
        if (!vnet.isEnabled()) await vnet.enable({ persist: false });
        netPort = vnet.addPort(stream, { mac: nextMac() });
      } catch (e) {
        console.warn("[machines] vnet attach failed — guest will have no network:", e);
      }
    }

    // ── Input capture (host-side; forwarded to the worker) ──────────────────
    // PS/2 semantics: relative mouse under pointer lock (first click captures,
    // Esc releases), QKeyCode-name keyboard events. Same listener shape as
    // v86.js.
    let focused = false;
    let buttonMask = 0;
    /** @type {Set<string>} QKeyCode names currently held (released on blur) */
    const heldKeys = new Set();

    // Browser→guest clipboard: on the canvas-focus click (a user gesture, so
    // readText is permitted) push the current browser clipboard to the guest,
    // deduped against the last value we saw either way. Best-effort.
    let lastClip = "";
    const syncClipboardToGuest = () => {
      if (!config.clipboard) return;
      navigator.clipboard
        ?.readText()
        .then((text) => {
          if (text && text !== lastClip) {
            lastClip = text;
            worker.postMessage({ type: "clip-in", text });
          }
        })
        .catch(() => {});
    };

    const isActive = () => focused || document.pointerLockElement === canvas;

    /** @param {boolean} down */
    const onKey = (down) => (ev) => {
      if (!isActive()) return;
      const name = qcodeForKeyEvent(ev.code);
      if (!name) return;
      ev.preventDefault();
      if (down) heldKeys.add(name);
      else heldKeys.delete(name);
      worker.postMessage({ type: "key", name, down });
    };
    const kd = onKey(true);
    const ku = onKey(false);

    const releaseHeldKeys = () => {
      for (const name of heldKeys) {
        worker.postMessage({ type: "key", name, down: false });
      }
      heldKeys.clear();
    };

    /** @param {MouseEvent} ev */
    const onMove = (ev) => {
      if (document.pointerLockElement !== canvas) return;
      worker.postMessage({ type: "mouse-delta", dx: ev.movementX, dy: ev.movementY });
    };
    /** @param {MouseEvent} ev */
    const onDown = (ev) => {
      canvas.focus();
      // This click is a user gesture — a good moment to pull the browser
      // clipboard into the guest so an in-guest paste sees the latest text.
      syncClipboardToGuest();
      if (document.pointerLockElement !== canvas) {
        canvas.requestPointerLock?.();
        return;
      }
      if (ev.button < 3) buttonMask |= 1 << ev.button;
      worker.postMessage({ type: "mouse-button", mask: buttonMask });
    };
    /** @param {MouseEvent} ev */
    const onUp = (ev) => {
      if (document.pointerLockElement !== canvas) return;
      if (ev.button < 3) buttonMask &= ~(1 << ev.button);
      worker.postMessage({ type: "mouse-button", mask: buttonMask });
    };
    /** @param {WheelEvent} ev */
    const onWheel = (ev) => {
      if (document.pointerLockElement !== canvas) return;
      ev.preventDefault();
      worker.postMessage({ type: "mouse-wheel", delta: ev.deltaY < 0 ? 1 : -1 });
    };
    const onFocus = () => {
      focused = true;
    };
    const onBlur = () => {
      focused = false;
      releaseHeldKeys();
    };
    const onPointerLockChange = () => {
      if (document.pointerLockElement !== canvas) releaseHeldKeys();
    };

    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("focus", onFocus);
    canvas.addEventListener("blur", onBlur);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    document.addEventListener("pointerlockchange", onPointerLockChange);

    /** @type {VmHandle} */
    return {
      // The boot medium's indicator (floppy/cdrom/hdd), plus the NIC when the
      // profile bridges onto the vnet LAN.
      devices: [
        {
          kind:
            config.media?.kind === "fda"
              ? "floppy"
              : config.media?.kind === "cdrom"
                ? "cdrom"
                : "hdd",
        },
        ...(netPort ? [{ kind: /** @type {"network"} */ ("network") }] : []),
      ],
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
      // Verification hook (backend-types contract, optional): does the guest
      // clipboard hub currently show OUR peer as owner — i.e. did a
      // browser→guest clipboard push land? Proves the browser→hub half without
      // a GUI guest. Resolves false when clipboard isn't enabled.
      clipboardOwnsProbe() {
        if (!config.clipboard) return Promise.resolve(false);
        const id = ++clipProbeSeq;
        return new Promise((resolve) => {
          pendingClipProbes.set(id, resolve);
          worker.postMessage({ type: "clip-owns", id });
        });
      },
      pause() {
        worker.postMessage({ type: "pause" });
      },
      resume() {
        worker.postMessage({ type: "resume" });
      },
      reset() {
        worker.postMessage({ type: "reset" });
      },
      async saveState() {
        const id = ++saveSeq;
        const result = await new Promise((resolve) => {
          pendingSaves.set(id, resolve);
          worker.postMessage({ type: "save", id });
        });
        if (result.error) throw new Error(result.error);
        return new Blob([result.buf]);
      },
      async destroy() {
        clearInterval(watchdog);
        netPort?.detach();
        try {
          if (document.pointerLockElement === canvas) document.exitPointerLock();
        } catch {}
        canvas.removeEventListener("mousemove", onMove);
        canvas.removeEventListener("mousedown", onDown);
        window.removeEventListener("mouseup", onUp);
        canvas.removeEventListener("wheel", onWheel);
        canvas.removeEventListener("focus", onFocus);
        canvas.removeEventListener("blur", onBlur);
        window.removeEventListener("keydown", kd);
        window.removeEventListener("keyup", ku);
        document.removeEventListener("pointerlockchange", onPointerLockChange);
        await new Promise((resolve) => {
          const onDestroyed = (e) => {
            if (e.data?.type === "destroyed") {
              worker.removeEventListener("message", onDestroyed);
              resolve(undefined);
            }
          };
          worker.addEventListener("message", onDestroyed);
          worker.postMessage({ type: "destroy" });
          setTimeout(resolve, 1000);
        });
        // Terminating this worker also kills QEMU's nested pthread workers.
        worker.terminate();
        screen.remove();
      },
    };
  },
};
