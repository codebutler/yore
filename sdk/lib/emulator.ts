import { promiseFrom } from "../std/promise.ts";
import type { EmulatorInit, EmulatorReply } from "./emulator/internal/protocol.ts";
// worker-host.js — main-thread side of the emulator harness. Spawns the
// worker, owns the two SharedArrayBuffers, blits the framebuffer to a retained
// Canvas, and forwards pointer/keyboard into the control SAB. Engine-agnostic:
// Mini vMac is the first caller; other engines can adopt it later.
import { INPUT, CONTROL_I32_LEN, framebufferByteLength } from "./emulator/internal/protocol.ts";
import { toMacKeyCode } from "./emulator/internal/keymap.ts";
import { createAudioBridge } from "./emulator/internal/audio-bridge.ts";
import { copyPublishedFrame, scheduleFramePoll } from "./emulator/internal/shared-framebuffer.ts";
import type { Canvas } from "../gui/toolkit.ts";
import { blitCanvasPixels } from "../gui/canvas-surface.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
import { workerHost } from "../platform/worker-host.ts";

/**
 * Starts the emulator harness on the main thread.
 *
 * @param {{
 *   engineUrl: string,
 *   canvas: Canvas,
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
 *   destroy(): Promise<void>,
 * }>}
 */
export function startEngine({
  engineUrl,
  canvas: canvasHandle,
  romBytes,
  diskBytes,
  maxW = 512,
  maxH = 342,
  onDiskActivity,
}: {
  engineUrl: string;
  /** Mounted retained guest canvas; its renderer owns the backing surface. */
  canvas: Canvas;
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
  destroy(): Promise<void>;
}> {
  return promiseFrom(() => {
    const canvas = canvasHandle;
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

    // Pre-allocated pixel buffer avoids a ~700KB GC-pressuring allocation every frame.
    const pixelBuf = new Uint8ClampedArray(framebufferByteLength(maxW, maxH));
    const owner = workerHost().createModuleWorker(
      new URL("./emulator/internal/emulator-worker.ts", import.meta.url),
    );
    const worker = owner.worker;

    // Actual screen dimensions are set when the worker reports {type:"video"}.
    // Until then, screenW/screenH guard against blitting before first video msg.
    let screenW = 0;
    let screenH = 0;
    let cancelPoll: (() => void) | null = null;
    let lastFrameSeq = 0;
    let alive = true;
    // pause is host-side only: the worker/guest keeps ticking but the display is
    // frozen and no input is forwarded. The esc glue has no clean pause hook so
    // we avoid sending pause/resume worker messages (emulator-worker.js does not
    // handle them). Note: "pause" = freeze display + stop input forwarding; the
    // guest continues running in the background — acceptable for v1.
    let paused = false;
    let closing: Promise<void> | null = null;
    worker.onerror = (event) => {
      console.error("[minivmac] worker error", event.message);
    };

    worker.onmessage = (e: MessageEvent<EmulatorReply>) => {
      const m = e.data;
      if (m.type === "video") {
        screenW = m.w;
        screenH = m.h;
        canvas.backing(m.w, m.h);
      } else if (m.type === "exit") {
        alive = false;
      } else {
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
      } satisfies EmulatorInit,
      [audio.port],
    );

    // Blit loop: when the worker has set frameReady, paint the framebuffer.
    // Drawing is gated on screenW/screenH being set by the {type:"video"} message.
    // Atomics.exchange clears the flag so each frame is drawn exactly once.
    const tick = () => {
      if (!alive) return;
      if (!paused && screenW > 0 && screenH > 0) {
        const pixelCount = screenW * screenH * 4;
        const sequence = copyPublishedFrame(
          control,
          INPUT.frameSeq,
          lastFrameSeq,
          frame,
          pixelBuf,
          pixelCount,
        );
        if (sequence !== null) {
          lastFrameSeq = sequence;
          Atomics.store(control, INPUT.frameReady, 0);
          blitCanvasPixels(
            canvas,
            { width: screenW, height: screenH, data: pixelBuf.subarray(0, pixelCount) },
            0,
            0,
          );
        }
      }
      cancelPoll = scheduleFramePoll(tick);
    };
    cancelPoll = scheduleFramePoll(tick);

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

    /** Maps a retained pointer sample to Mac screen coordinates. */
    const macXY = (clientX: number, clientY: number): [number, number] => {
      const r = canvas.measure();
      return [
        Math.round(((clientX - r.left) / r.width) * screenW),
        Math.round(((clientY - r.top) / r.height) * screenH),
      ];
    };

    const onMove = (clientX: number, clientY: number) => {
      if (paused) return;
      withLock(() => {
        const [x, y] = macXY(clientX, clientY);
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

    canvas.onPointer((event) => {
      if (event.phase === "move") onMove(event.clientX, event.clientY);
      else if (event.phase === "down") {
        canvas.capturePointer(event.pointerId);
        canvas.focus();
        onMove(event.clientX, event.clientY);
        onBtn(true);
      } else if (event.phase === "up" || event.phase === "cancel") onBtn(false);
    });
    canvas.onRightClick(() => ({ type: "prevent-default" }));
    widgetKernel(canvas).onKeyEvent((event) => {
      if (paused) return;
      const mkc = toMacKeyCode(event.code);
      if (mkc == null) return;
      withLock(() => {
        Atomics.store(control, INPUT.keyCode, mkc);
        Atomics.store(control, INPUT.keyState, event.kind === "down" ? 1 : 0);
        Atomics.store(control, INPUT.keyEventFlag, 1);
      });
      return { type: "prevent-default" };
    });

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
        if (closing) return closing;
        alive = false;
        cancelPoll?.();
        // Wake any blocked Atomics.wait in the worker before terminate, so the
        // worker exits cleanly rather than being killed mid-wait.
        Atomics.store(control, INPUT.running, 0);
        Atomics.notify(control, INPUT.running);
        audio.stop();
        return (closing = owner.dispose());
      },
    };
  });
}
