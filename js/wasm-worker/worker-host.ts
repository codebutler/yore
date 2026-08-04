// worker-host.js — main-thread side of the emulator harness. Spawns the
// worker, owns the two SharedArrayBuffers, blits the framebuffer to a canvas
// on rAF, and forwards pointer/keyboard into the control SAB. Engine-agnostic:
// Mini vMac is the first caller; other engines can adopt it later.
import { INPUT, CONTROL_I32_LEN, framebufferByteLength } from "./protocol.ts";
import { toMacKeyCode } from "./keymap.ts";
import { createAudioBridge } from "./audio-bridge.ts";
import type { El } from "../../sdk/platform/dom.ts";

/**
 * Starts the emulator harness on the main thread.
 *
 * @param {{
 *   engineUrl: string,
 *   canvas: HTMLCanvasElement,
 *   romBytes: Uint8Array,
 *   diskBytes: Uint8Array,
 *   maxW?: number,
 *   maxH?: number,
 * }} opts
 * @returns {Promise<{
 *   pause(): void,
 *   resume(): void,
 *   reset(): void,
 *   readDisk(index?: number): Promise<Uint8Array|null>,
 *   destroy(): void,
 * }>}
 */
export async function startEngine({
  engineUrl,
  canvas: canvasHandle,
  romBytes,
  diskBytes,
  maxW = 512,
  maxH = 342,
  onDiskActivity,
}: {
  engineUrl: string;
  /** The on-screen `<canvas>`, as platform's `El` handle (so a DOM-free
   *  caller — Machines' minivmac.ts — never names `HTMLCanvasElement` itself).
   *  MUST be a plain, never-transferred canvas: this file calls
   *  `getContext("2d")` on it directly, which throws on one whose control was
   *  already handed to an `OffscreenCanvas` (e.g. via
   *  `sdk/platform/canvas.ts`'s `CanvasEl`). */
  canvas: El;
  romBytes: Uint8Array;
  diskBytes: Uint8Array;
  maxW?: number;
  maxH?: number;
  /** Optional: guest disk read/write activity (Machines statusbar LED). */
  onDiskActivity?: () => void;
}): Promise<{
  pause(): void;
  resume(): void;
  reset(): void;
  readDisk(index?: number): Promise<Uint8Array | null>;
  destroy(): void;
}> {
  const canvas = canvasHandle.raw as HTMLCanvasElement;
  const controlSAB = new SharedArrayBuffer(CONTROL_I32_LEN * 4);
  const framebufferSAB = new SharedArrayBuffer(framebufferByteLength(maxW, maxH));
  const control = new Int32Array(controlSAB);
  const frame = new Uint8ClampedArray(framebufferSAB);

  // The disk lives in a SharedArrayBuffer so snapshots (readDisk) work WITHOUT a
  // worker round-trip. That matters because the emulator's main loop blocks the
  // worker thread (it parks in Atomics.wait between ticks), so the worker never
  // services postMessage after boot — a message-based readDisk would hang, and
  // since the window's close path awaits saveState(), closing the VM would hang
  // too. With the disk in a SAB the host reads the live bytes directly.
  const diskSAB = new SharedArrayBuffer(diskBytes.length);
  new Uint8Array(diskSAB).set(diskBytes);

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  // Pre-allocated pixel buffer avoids a ~700KB GC-pressuring allocation every frame.
  const pixelBuf = new Uint8ClampedArray(framebufferByteLength(maxW, maxH));
  const worker = new Worker(new URL("./emulator-worker.ts", import.meta.url), {
    type: "module",
  });

  // Actual screen dimensions are set when the worker reports {type:"video"}.
  // Until then, screenW/screenH guard against blitting before first video msg.
  let screenW = 0;
  let screenH = 0;
  let raf = 0;
  let alive = true;
  // pause is host-side only: the worker/guest keeps ticking but the display is
  // frozen and no input is forwarded. The esc glue has no clean pause hook so
  // we avoid sending pause/resume worker messages (emulator-worker.js does not
  // handle them). Note: "pause" = freeze display + stop input forwarding; the
  // guest continues running in the background — acceptable for v1.
  let paused = false;

  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "video") {
      screenW = m.w;
      screenH = m.h;
      canvas.width = m.w;
      canvas.height = m.h;
    } else if (m.type === "exit") {
      alive = false;
    } else if (m.type === "disk-activity") {
      onDiskActivity?.();
    }
  };

  // Audio: the worker posts the guest's PCM to this port, which the bridge plays
  // on the main thread. The port is transferred to the worker.
  const audio = createAudioBridge();
  worker.postMessage(
    {
      type: "init",
      engineUrl,
      romBytes,
      diskSAB,
      framebufferSAB,
      controlSAB,
      audioPort: audio.port,
    },
    [audio.port],
  );

  // Blit loop: when the worker has set frameReady, paint the framebuffer.
  // Drawing is gated on screenW/screenH being set by the {type:"video"} message.
  // Atomics.exchange clears the flag so each frame is drawn exactly once.
  const tick = () => {
    if (!alive) return;
    if (!paused && screenW > 0 && screenH > 0) {
      if (Atomics.exchange(control, INPUT.frameReady, 0)) {
        // Copy into the pre-allocated plain-ArrayBuffer pixel buffer.
        // ImageData requires a plain ArrayBuffer (not SharedArrayBuffer);
        // pixelBuf is backed by a plain ArrayBuffer, so no allocation per frame.
        const pixelCount = screenW * screenH * 4;
        pixelBuf.set(frame.subarray(0, pixelCount));
        const img = new ImageData(pixelBuf.subarray(0, pixelCount), screenW, screenH);
        ctx.putImageData(img, 0, 0);
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  // Input: all writes are under the SAB lock so the engine reads a consistent tick.
  /**
   * @param {() => void} fn
   */
  const withLock = (fn: () => void) => {
    if (Atomics.compareExchange(control, INPUT.lock, 0, 1) !== 0) return;
    try {
      fn();
    } finally {
      Atomics.store(control, INPUT.lock, 0);
    }
  };

  /**
   * Maps canvas-relative pointer position to Mac screen coordinates.
   * @param {MouseEvent} ev
   * @returns {[number, number]}
   */
  const macXY = (ev: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.round(((ev.clientX - r.left) / r.width) * screenW),
      Math.round(((ev.clientY - r.top) / r.height) * screenH),
    ];
  };

  /** @param {MouseEvent} ev */
  const onMove = (ev: MouseEvent) => {
    if (paused) return;
    withLock(() => {
      const [x, y] = macXY(ev);
      Atomics.store(control, INPUT.mousePositionX, x);
      Atomics.store(control, INPUT.mousePositionY, y);
      Atomics.store(control, INPUT.mousePositionFlag, 1);
    });
  };

  /**
   * @param {boolean} down
   */
  const onBtn = (down: boolean) => {
    if (paused) return;
    withLock(() => Atomics.store(control, INPUT.mouseButtonState, down ? 1 : 0));
  };

  /**
   * @param {boolean} down
   * @returns {(ev: KeyboardEvent) => void}
   */
  const onKey =
    (down: boolean): ((ev: KeyboardEvent) => void) =>
    (ev) => {
      if (paused) return;
      const mkc = toMacKeyCode(ev.code);
      if (mkc == null) return;
      ev.preventDefault();
      withLock(() => {
        Atomics.store(control, INPUT.keyCode, mkc);
        Atomics.store(control, INPUT.keyState, down ? 1 : 0);
        Atomics.store(control, INPUT.keyEventFlag, 1);
      });
    };

  const md = () => onBtn(true);
  const mu = () => onBtn(false);
  const kd = onKey(true);
  const ku = onKey(false);

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mousedown", md);
  window.addEventListener("mouseup", mu);
  // canvas needs tabIndex to receive keyboard events when focused
  canvas.tabIndex = 0;
  canvas.addEventListener("keydown", kd);
  canvas.addEventListener("keyup", ku);

  return {
    // pause/resume are host-side only: stop blitting and forwarding input.
    // The worker guest keeps ticking in the background (no worker message sent).
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    // reset sends MKC_Reset (0x91) — the code OSGLUESC.c maps to MKC_Reset.
    reset() {
      withLock(() => {
        Atomics.store(control, INPUT.keyCode, 0x91);
        Atomics.store(control, INPUT.keyState, 1);
        Atomics.store(control, INPUT.keyEventFlag, 1);
      });
    },
    /**
     * Snapshot the current disk. Reads the shared disk SAB directly — no worker
     * round-trip (the worker is parked in the blocking emulator loop and can't
     * answer messages). `index` is accepted for API symmetry; only disk 0 exists.
     * @param {number} [index]
     * @returns {Promise<Uint8Array|null>}
     */
    readDisk(index: number = 0): Promise<Uint8Array | null> {
      if (index !== 0) return Promise.resolve(null);
      return Promise.resolve(new Uint8Array(diskSAB).slice());
    },
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      // Wake any blocked Atomics.wait in the worker before terminate, so the
      // worker exits cleanly rather than being killed mid-wait.
      Atomics.store(control, INPUT.running, 0);
      Atomics.notify(control, INPUT.running);
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", md);
      window.removeEventListener("mouseup", mu);
      canvas.removeEventListener("keydown", kd);
      canvas.removeEventListener("keyup", ku);
      audio.stop();
      worker.terminate();
    },
  };
}
