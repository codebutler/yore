// v86.js — the v86 (x86) backend, running OFF the main thread.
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
import { V86_PROFILES } from "./v86-catalog.js";
import { getInstalledImage, v86StreamedAssets } from "../image-store.ts";
import { createKeyTranslator } from "./v86-keymap.js";
import { mountGuestScreen } from "./screen.js";
import { createNetBridge } from "./v86-net-bridge.js";
import { createSerialBridge } from "./v86-serial-bridge.js";
import { createNinePBridge } from "./v86-9p-bridge.js";
import { createV86NetworkStream } from "../../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../vnet/index.js";

// Distinct tap-port MAC per booted v86 guest, in the project's
// 52:54:00:cb:00:NN range (the Linux guest owns :02). Incremented per boot so
// two running VMs never collide on the bridge. Module-level on purpose: it's a
// shared allocation counter for the backend, like vnet's own nextPortId.
let nextMacByte = 0x10;
function nextPortMac() {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:00:${n.toString(16).padStart(2, "0")}`;
}
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */
/** @typedef {import("./backend-types.js").SettingsField} SettingsField */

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

/** v86's derived default boot order when config sets none (libv86 fill_cmos).
 *  @param {{ fda?: unknown, hda?: unknown }} c @returns {number} */
function defaultBootOrder(c) {
  if (c.fda) return 0x321;
  if (c.hda) return 0x312;
  return 0x123;
}

/** Ascending choice list guaranteed to contain the profile's default.
 *  @param {number[]} choices @param {number} def @returns {number[]} */
function withDefault(choices, def) {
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

/** @type {Backend} */
export const v86Backend = {
  id: "v86",
  label: "v86 (x86 PC)",
  exclusive: false,
  catalog() {
    return V86_PROFILES;
  },
  imageAssets(profile) {
    // The profile's part-streamed boot media (the copy.sh scheme) — the
    // manager pre-downloads these into the machines image store (#605); the
    // boot() below swaps each installed one to a local Blob-backed File.
    return v86StreamedAssets(/** @type {Record<string, unknown>} */ (profile.config)).map(
      (m) => m.asset,
    );
  },
  settingsFields(profile) {
    // The v86-native config knobs safe to override per-VM. Keys are passed
    // through opaquely by the manager and merged over config at boot; each
    // field carries its own EFFECTIVE default (which only this backend knows —
    // memory/vga fall back to v86's own defaults, boot_order is derived from
    // the primary disk, acpi defaults to off). See backend-types.js
    // "settingsFields".
    const c =
      /** @type {{ memory_size?: number, vga_memory_size?: number, boot_order?: number, acpi?: boolean, fda?: unknown, hda?: unknown }} */ (
        profile.config
      );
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
  async boot(container, profile, savedState, onProgress) {
    const canvas = document.createElement("canvas");
    // Seed an initial size so fitWindowToGuest has dimensions before the first
    // frame; the worker reports the real resolution on the first ImageBitmap.
    canvas.width = 720;
    canvas.height = 400;
    canvas.tabIndex = 0;
    const screen = mountGuestScreen(container, canvas);
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));

    // The worker runs as a Blob URL (not the http-served script directly) so it
    // inherits THIS document's referrer policy — index.html's <meta
    // name="referrer" content="no-referrer">. That matters because the worker's
    // XHR loads OS images from i.copy.sh, whose CDN hotlink-guard 403s any
    // request carrying a Referer. An http(s)-URL worker takes its referrer
    // policy from the worker script's response headers (absent on GitHub
    // Pages), not the document — so it would leak a Referer and 403. A
    // same-origin Blob worker has no response of its own and inherits ours.
    const workerSrc = await (await fetch(new URL("./v86-worker.js", import.meta.url))).text();
    const workerUrl = URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" }));
    const worker = new Worker(workerUrl);
    URL.revokeObjectURL(workerUrl);

    // Boot resolves when the worker constructs the emulator (or rejects on a
    // construction/import error).
    let bootResolve, bootReject;
    const booted = new Promise((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });

    /** @type {Map<number, (v: any) => void>} pending save-state round-trips */
    const pendingSaves = new Map();
    let saveSeq = 0;
    // vnet bridge: the emulator's NIC lives in the worker, so guest→host frames
    // arrive as "net-send" messages and are fed in via netBridge.deliver(); the
    // shim it exposes is handed to createV86NetworkStream below.
    const netBridge = createNetBridge(worker);
    // Serial bridge for UART 1 (COM2 → guest /dev/ttyS1): the qemu-guest-agent
    // byte channel (#436), surfaced on the VmHandle as serial(uart).
    const serialBridge = createSerialBridge(worker, 1);
    /** @type {ReturnType<typeof createNinePBridge> | null} */
    let ninepBridge = null;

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
          if (m.resized && (canvas.width !== bmp.width || canvas.height !== bmp.height)) {
            // Setting width/height mutates the attributes, which fitWindowToGuest
            // observes to re-fit the window on a guest resolution change.
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          ctx.drawImage(bmp, 0, 0);
          bmp.close();
          break;
        }
        case "net-send":
          netBridge.deliver(m.frame);
          break;
        case "serial-out":
          if (m.uart === serialBridge.uart) serialBridge.deliver(m.data);
          break;
        case "9p-request":
          // A raw 9P T-message from the guest's virtio-9p device (#428-B).
          ninepBridge?.handleRequest(m.id, m.bytes);
          break;
        case "save-result": {
          const resolve = pendingSaves.get(m.id);
          if (resolve) {
            pendingSaves.delete(m.id);
            resolve(m);
          }
          break;
        }
      }
    };

    // virtio-9p pc-VFS bridge (#428-B): profiles that opt in via
    // `pc_vfs_9p: true` get pc's filesystem as a paravirtual 9p device — the
    // guest mounts `host9p` with trans=virtio, no NIC/DHCP needed. Frames are
    // served by the SAME shared 9P server as the TCP :564 export, under a cid
    // from the shared allocator (fid namespaces must never collide across
    // transports). Lazy import (guest-services pulls the VFS, which a non-9p
    // boot shouldn't load), placed AFTER worker.onmessage is assigned so the
    // await can't open a gap where early worker messages are dropped.
    if (profile.config?.pc_vfs_9p) {
      const { getNinePServer, allocCid } = await import("../../../guest-services.js");
      ninepBridge = createNinePBridge({
        server: getNinePServer(),
        cid: allocCid(),
        postReply: (id, bytes) =>
          worker.postMessage({ type: "9p-reply", id, bytes }, [bytes.buffer]),
      });
    }

    const config = { ...profile.config };
    // Downloaded-image swap (#605): every part-streamed medium already in the
    // machines image store boots from the local bytes instead of the network.
    // v86's buffer resolver takes a File with `async: true` as a lazily-read
    // disk (FileReader on Blob slices — never materialized whole in memory),
    // so wrap the store's composite Blob in a File. Not installed (user
    // cancelled the download, or deleted the store) → the original url config
    // streams exactly as before.
    for (const { kind, asset } of v86StreamedAssets(config)) {
      try {
        const blob = await getInstalledImage(asset.url);
        if (blob) config[kind] = { buffer: new File([blob], asset.name), async: true };
      } catch (e) {
        console.warn(`[machines] image store read failed for ${asset.name} — streaming:`, e);
      }
    }
    // ArrayBuffers are transferred to the worker so restore is zero-copy.
    const transfer = [];
    let savedBuf = null;
    if (savedState) {
      savedBuf = await savedState.arrayBuffer();
      transfer.push(savedBuf);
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
        config,
        savedState: savedBuf,
      },
      transfer,
    );

    await booted;

    // ── vnet: bridge the guest NIC (in the worker) onto the virtual LAN ──────
    // The emulator runs in the worker, so we hand createV86NetworkStream a tiny
    // host-side shim that proxies its two hooks over postMessage: guest→host
    // frames arrive as "net-send" (delivered through onNetSend), host→guest
    // frames go back as "net-recv". The guest leases an IP via DHCP and can
    // ping/be-pinged on 10.0.2.0/24. Bring the LAN up transiently
    // (persist:false) so a VM boot never clobbers the user's saved TCP/IP
    // enabled-preference (owned by the control panel). Best-effort: a vnet
    // failure degrades to "no network", it must never fail the boot.
    /** @type {{ id: string, detach(): void } | null} */
    let netPort = null;
    try {
      const stream = createV86NetworkStream(/** @type {any} */ (netBridge.netShim));
      if (!vnet.isEnabled()) await vnet.enable({ persist: false });
      netPort = vnet.addPort(stream, { mac: nextPortMac() });
    } catch (e) {
      console.warn("[machines] vnet attach failed — guest will have no network:", e);
    }

    // ── Input capture (host-side; forwarded to the worker) ──────────────────
    const translator = createKeyTranslator();
    let focused = false;
    const buttons = [false, false, false]; // left, middle, right

    const isActive = () => focused || document.pointerLockElement === canvas;

    /** @param {boolean} down */
    const onKey = (down) => (ev) => {
      if (!isActive()) return;
      const codes = translator.translate(ev.code, ev.keyCode, down, ev.repeat);
      if (codes.length) {
        ev.preventDefault();
        worker.postMessage({ type: "scancodes", codes });
      }
    };
    const kd = onKey(true);
    const ku = onKey(false);

    const releaseHeldKeys = () => {
      const codes = translator.releaseAll();
      if (codes.length) worker.postMessage({ type: "scancodes", codes });
    };

    /** @param {MouseEvent} ev */
    const onMove = (ev) => {
      if (document.pointerLockElement !== canvas) return;
      worker.postMessage({ type: "mouse-delta", dx: ev.movementX, dy: ev.movementY });
    };
    /** @param {MouseEvent} ev */
    const onDown = (ev) => {
      canvas.focus();
      // First click captures the pointer (VirtualBox-style); Esc releases it.
      if (document.pointerLockElement !== canvas) {
        canvas.requestPointerLock?.();
        return;
      }
      if (ev.button < 3) buttons[ev.button] = true;
      worker.postMessage({ type: "mouse-button", buttons: [...buttons] });
    };
    /** @param {MouseEvent} ev */
    const onUp = (ev) => {
      if (document.pointerLockElement !== canvas) return;
      if (ev.button < 3) buttons[ev.button] = false;
      worker.postMessage({ type: "mouse-button", buttons: [...buttons] });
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
      // Virtual hardware shown as status-bar indicators: an IDE hard disk, the
      // ATAPI optical drive (always present — insertCd targets it), and the
      // emulated NIC bridged onto the vnet LAN.
      devices: [{ kind: "hdd" }, { kind: "cdrom" }, { kind: "network" }],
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
        // Only COM2 is bridged today; other uarts return null (contract:
        // callers must handle a backend/uart without a channel).
        return uart === serialBridge.uart ? serialBridge.channel : null;
      },
      insertCd(image) {
        // Hot-insert a CD image (#435). Transfer the ArrayBuffer to the worker
        // (zero-copy) — the contract says insertCd takes buffer ownership.
        worker.postMessage({ type: "insert-cd", data: image }, [image]);
      },
      ejectCd() {
        worker.postMessage({ type: "eject-cd" });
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
        ninepBridge?.close(); // drop late 9P replies once the VM is going away
        try {
          netPort?.detach();
        } catch {}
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
        // Ask the worker to power down, then terminate it.
        await new Promise((resolve) => {
          const onDestroyed = (e) => {
            if (e.data?.type === "destroyed") {
              worker.removeEventListener("message", onDestroyed);
              resolve();
            }
          };
          worker.addEventListener("message", onDestroyed);
          worker.postMessage({ type: "destroy" });
          setTimeout(resolve, 1000); // don't hang teardown if the worker is wedged
        });
        worker.terminate();
        screen.remove();
      },
    };
  },
};
