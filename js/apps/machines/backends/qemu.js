// qemu.js — the QEMU (wasm) backend: modern x86_64 guests via a vendored
// build of ktock/qemu-wasm (QEMU 8.2 + wasm TCG), running OFF the main thread
// (#428-C).
//
// The engine is a multi-hundred-MB-class emscripten build, so it is NOT
// vendored in-repo: engine + BIOS + guest image ship together on a disc
// package (ensureDisc, .claude/rules/disc-packages.md) and are read back as
// Blobs from the mounted disc. The emulator itself is instantiated inside a
// module worker (qemu-worker.js); QEMU's main() then runs on a nested worker
// pthread (-sPROXY_TO_PTHREAD), so this host module only blits frames and
// forwards input — the v86.js shape exactly.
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
import { QEMU_PROFILES } from "./qemu-catalog.js";
import { qcodeForKeyEvent } from "./qemu-keymap.js";
import { mountGuestScreen } from "./screen.js";

/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

const MB = 1024 * 1024;
const MEMORY_CHOICES = [256, 512, 1024].map((n) => n * MB);

/** @type {Backend} */
export const qemuBackend = {
  id: "qemu",
  label: "QEMU (x86-64 PC)",
  exclusive: false,
  catalog() {
    return QEMU_PROFILES;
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

    // Install/mount the engine+guest disc (instant when already installed;
    // the Setup wizard handles download UX on first use), then read every
    // asset back as Blobs. The disc package IS the asset-sourcing story —
    // nothing streams from a remote host at boot.
    const { ensureDisc } = await import("../../../packages/install.js");
    const vfs = await import("../../../vfs/index.js");
    const mountPath = await ensureDisc(config.pkgId);
    /** @type {Record<string, Blob>} */
    const files = {};
    for (const name of [...config.engineFiles, ...config.pack]) {
      files[name] = await vfs.readBlob(`${mountPath}/${name}`);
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

    let bootResolve, bootReject;
    const booted = new Promise((res, rej) => {
      bootResolve = res;
      bootReject = rej;
    });

    /** @type {Map<number, (v: any) => void>} */
    const pendingSaves = new Map();
    let saveSeq = 0;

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
          // Fired once with done:true on the first painted frame — the guest
          // is up. (Asset "downloads" are the disc install, which has its own
          // wizard UX before boot() gets here.)
          if (onProgress && m.done) onProgress({ loaded: 0, done: true });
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
      }
    };

    const memoryBytes = config.memoryBytes ?? 512 * MB;
    const args = [
      "-m",
      `${Math.round(memoryBytes / MB)}M`,
      ...config.args,
      ...(savedState ? ["-incoming", "file:/state.bin"] : []),
    ];
    /** @type {Transferable[]} */
    const transfer = [];
    let savedBuf = null;
    if (savedState) {
      savedBuf = await savedState.arrayBuffer();
      transfer.push(savedBuf);
    }
    worker.postMessage(
      {
        type: "init",
        engineJs: config.engineJs,
        files,
        pack: config.pack,
        args,
        savedState: savedBuf,
      },
      transfer,
    );

    await booted;

    // ── Input capture (host-side; forwarded to the worker) ──────────────────
    // PS/2 semantics: relative mouse under pointer lock (first click captures,
    // Esc releases), QKeyCode-name keyboard events. Same listener shape as
    // v86.js.
    let focused = false;
    let buttonMask = 0;
    /** @type {Set<string>} QKeyCode names currently held (released on blur) */
    const heldKeys = new Set();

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
      // virtio-blk primary disk; no optical drive or NIC yet (the full virtio
      // zoo — 9p, virtio-serial/qemu-ga, vnet bridging — is the documented
      // follow-up on #428).
      devices: [{ kind: "hdd" }],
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
