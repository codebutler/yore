// basilisk-host.ts — main-thread side of the Basilisk II harness.
// Spawns basilisk-worker.ts, owns SABs, blits RGBA to canvas, forwards input
// via Infinite Mac's cyclical lock protocol, bridges ether/clipboard/audio/CD.
import { promiseFrom } from "../../../std/promise.ts";
import {
  type BasiliskWorkerEvent,
  INPUT,
  CONTROL_I32_LEN,
  DISK_BLOCK_SIZE,
  framebufferByteLength,
  dirtyBitmapByteLength,
  markRestoredBlocks,
  tryAcquireUiLock,
  releaseUiLock,
} from "./basilisk-protocol.ts";
import { toMacKeyCode } from "./keymap.ts";
import { createAudioBridge } from "./audio-bridge.ts";
import { copyPublishedFrame, scheduleFramePoll } from "./shared-framebuffer.ts";
import { ETHER_RING_BYTES, createEtherRingWriter } from "./basilisk-ether-ring.ts";
import { CLIPBOARD_BUFFER_SIZE, writeClipboardBuffer } from "./basilisk-clipboard.ts";
import { CD_CTRL, CD_CTRL_BYTES, CD_MAX_BYTES, CD_OP } from "./basilisk-cd-mailbox.ts";
import { copyText, getClipboardText as getPcClipboardText } from "../../../system/clipboard.ts";
import type { Canvas } from "../../../gui/toolkit.ts";
import { blitCanvasPixels } from "../../../gui/canvas-surface.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { workerHost } from "../../../platform/worker-host.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { factoryXpram, isXpramImage } from "./basilisk-xpram.ts";

// localStorage["yore.machines.basiliskLog"]="1" forwards the engine's own
// stdout/stderr (Basilisk's printf: PRAM changes, driver messages) to the
// page console as `[basilisk-engine]` lines. The worker's console is otherwise
// invisible to anything that only reads the page.
const ENGINE_LOG = readLocalStorage("yore.machines.basiliskLog") === "1";
// localStorage["yore.machines.basiliskDiskDebug"]="1" logs every write the
// guest makes to a disk other than the boot disk, and every write the worker
// refuses, as `[basilisk-disk]` lines (it implies basiliskLog's forwarding).
// A volume the guest believes writable but whose writes the host drops is
// the failure it exists to show.
const DISK_DEBUG = readLocalStorage("yore.machines.basiliskDiskDebug") === "1";

export interface BasiliskDirtyBlock {
  index: number;
  data: Uint8Array;
}

export interface BasiliskExtfsFile {
  relPath: string;
  bytes: Uint8Array;
  /** A directory (no bytes): lets the caller tell a folder's Finder info
   *  helper from a file's. */
  dir?: boolean;
}

export interface BasiliskEngineHandle {
  pause(): void;
  resume(): void;
  reset(): void;
  readDisk(index?: number): Promise<Uint8Array | null>;
  /** Dirty 4 KiB blocks since boot (host packs into CBHD). */
  readDirtyBlocks(): BasiliskDirtyBlock[];
  /** The guest's parameter RAM as the engine last saved it (basilisk-xpram.ts);
   *  until it saves, what the session booted with. */
  readXpram(): Uint8Array;
  insertCd(image: ArrayBuffer): Promise<void>;
  ejectCd(): Promise<void>;
  /** Push browser/pc clipboard text into the guest SAB (call on user gesture). */
  pushClipboard(text: string): void;
  /** Deliver a vnet frame into the guest RX ring + raise ether IRQ. */
  receiveEthernet(frame: Uint8Array): void;
  /** Guest MAC announced via etherInit (may be null until boot). */
  getEthernetMac(): string | null;
  markAudioRunning(): void;
  /** Called once when the engine stops by itself: main() returned (the guest
   *  shut the machine down, or the engine quit on its own), or it threw
   *  (`failed`). Not called for destroy(). */
  onStopped(cb: (stop: { reason: string; failed: boolean }) => void): void;
  /** Signals stop, waits for ExtFS flush, terminates the worker. */
  destroy(): Promise<BasiliskExtfsFile[]>;
}

export function startBasiliskEngine({
  engineUrl,
  canvas: canvasHandle,
  romBytes,
  diskBytes,
  restoredBlocks,
  extraDisks,
  extfsSeed,
  xpram,
  factoryNodeHint,
  etherAddress,
  ramsize,
  screenW: prefW = 640,
  screenH: prefH = 480,
  maxW = 1024,
  maxH = 768,
  onDiskActivity,
  onNetSend,
  onAudioActivity,
}: {
  engineUrl: string;
  /** Mounted retained guest canvas; its renderer owns the backing surface. */
  canvas: Canvas;
  romBytes: Uint8Array;
  diskBytes: Uint8Array;
  /** Blocks of `diskBytes` that already differ from the base image (a restored overlay). */
  restoredBlocks?: { indices: Iterable<number>; blockSize: number };
  /** Read-only side volumes (e.g. Infinite HD stub). */
  extraDisks?: Array<{ name: string; bytes: Uint8Array }>;
  /** Seed files for ExtFS /Shared (relative paths). */
  extfsSeed?: Array<{ relPath: string; bytes: Uint8Array }>;
  /** Parameter RAM saved by an earlier session; anything but a whole, signed
   *  image boots from factoryXpram() instead. */
  xpram?: Uint8Array | null;
  /** The AppleTalk node a machine with no saved PRAM tries first (its
   *  factory image's hint, basilisk-xpram.ts). A saved image keeps its own. */
  factoryNodeHint?: number;
  /** The machine's Ethernet address (6 bytes, unicast). The engine (patch
   *  0003) uses it instead of drawing a random one each boot. */
  etherAddress?: Uint8Array | null;
  ramsize?: number;
  screenW?: number;
  screenH?: number;
  maxW?: number;
  maxH?: number;
  onDiskActivity?: (kind?: string, id?: string) => void;
  onNetSend?: (frame: Uint8Array) => void;
  onAudioActivity?: () => void;
}): Promise<BasiliskEngineHandle> {
  return promiseFrom(() => {
    const canvas = canvasHandle;
    const controlSAB = new SharedArrayBuffer(CONTROL_I32_LEN * 4);
    const framebufferSAB = new SharedArrayBuffer(framebufferByteLength(maxW, maxH));
    const control = new Int32Array(controlSAB);
    const frame = new Uint8ClampedArray(framebufferSAB);

    const diskSAB = new SharedArrayBuffer(diskBytes.length);
    new Uint8Array(diskSAB).set(diskBytes);
    const dirtyBitmapSAB = new SharedArrayBuffer(dirtyBitmapByteLength(diskBytes.length));
    const dirtyBits = new Uint8Array(dirtyBitmapSAB);
    if (restoredBlocks)
      markRestoredBlocks(dirtyBits, restoredBlocks.indices, restoredBlocks.blockSize);

    const etherSAB = new SharedArrayBuffer(ETHER_RING_BYTES);
    const etherWriter = createEtherRingWriter(etherSAB);
    let etherIrqPending = false;

    const clipboardSAB = new SharedArrayBuffer(CLIPBOARD_BUFFER_SIZE);
    writeClipboardBuffer(clipboardSAB, getPcClipboardText() || "");

    const cdCtrlSAB = new SharedArrayBuffer(CD_CTRL_BYTES);
    const cdImageSAB = new SharedArrayBuffer(CD_MAX_BYTES);
    const cdCtrl = new Int32Array(cdCtrlSAB);
    const cdImage = new Uint8Array(cdImageSAB);

    const audio = createAudioBridge();

    const pixelBuf = new Uint8ClampedArray(framebufferByteLength(maxW, maxH));

    const owner = workerHost().createModuleWorker(new URL("./basilisk-worker.ts", import.meta.url));
    const worker = owner.worker;

    let screenW = 0;
    let screenH = 0;
    let cancelPoll: (() => void) | null = null;
    let lastFrameSeq = 0;
    let alive = true;
    let paused = false;
    let etherMac: string | null = null;
    // A machine with no saved parameter RAM boots from the factory image.
    let latestXpram: Uint8Array = isXpramImage(xpram)
      ? xpram.slice()
      : factoryXpram({ nodeHint: factoryNodeHint });
    let extfsFlushResolve: ((files: BasiliskExtfsFile[]) => void) | null = null;
    let mediaResolve: ((ok: boolean) => void) | null = null;
    let destruction: Promise<BasiliskExtfsFile[]> | null = null;
    /** Set when the engine stopped by itself; it sent its ExtFS files then. */
    let stoppedFiles: BasiliskExtfsFile[] | null = null;
    const stoppedListeners: Array<(stop: { reason: string; failed: boolean }) => void> = [];

    worker.onmessage = ({ data: m }: MessageEvent<BasiliskWorkerEvent>) => {
      switch (m.type) {
        case "video": {
          screenW = m.w;
          screenH = m.h;
          canvas.backing(m.w, m.h);
          break;
        }
        case "exit": {
          // The engine's main() returned; the worker already sent the last PRAM
          // and ExtFS state. The canvas keeps its last frame.
          if (!alive) return;
          alive = false;
          stoppedFiles ??= [];
          const stop = { reason: m.reason ?? "stopped", failed: m.failed === true };
          if (stop.failed) console.error("[basilisk] engine stopped:", stop.reason);
          else if (ENGINE_LOG) console.log("[basilisk-engine] stopped:", stop.reason);
          for (const cb of stoppedListeners.splice(0)) cb(stop);
          break;
        }
        case "disk-activity": {
          onDiskActivity?.(m.kind, m.id);
          break;
        }
        case "net-send": {
          onNetSend?.(m.frame);
          break;
        }
        case "xpram": {
          const bytes = new Uint8Array(m.bytes);
          if (isXpramImage(bytes)) latestXpram = bytes;
          break;
        }
        case "engine-log": {
          console.log("[basilisk-engine]", m.line);
          break;
        }
        case "ether-init": {
          etherMac = m.mac;
          break;
        }
        case "clip-out": {
          if (m.text) void copyText(m.text);
          break;
        }
        case "cd-ack":
        case "cd-ejected": {
          mediaResolve?.(true);
          mediaResolve = null;
          break;
        }
        case "extfs-flush": {
          const files: BasiliskExtfsFile[] = m.files.map((f) => ({
            relPath: f.relPath,
            bytes: new Uint8Array(f.bytes),
          }));
          for (const relPath of m.dirs ?? [])
            files.push({ relPath, bytes: new Uint8Array(0), dir: true });
          if (extfsFlushResolve) extfsFlushResolve(files);
          else stoppedFiles = files; // sent unasked: the engine is stopping itself
          extfsFlushResolve = null;
          break;
        }
      }
    };

    // Copy rom into a transferable-friendly plain buffer.
    const romCopy = romBytes.buffer.slice(
      romBytes.byteOffset,
      romBytes.byteOffset + romBytes.byteLength,
    ) as ArrayBuffer;

    const extraPayload = (extraDisks ?? []).map((d) => {
      const buf = d.bytes.buffer.slice(
        d.bytes.byteOffset,
        d.bytes.byteOffset + d.bytes.byteLength,
      ) as ArrayBuffer;
      return { name: d.name, bytes: buf };
    });

    const seedPayload = (extfsSeed ?? []).map((f) => {
      const buf = f.bytes.buffer.slice(
        f.bytes.byteOffset,
        f.bytes.byteOffset + f.bytes.byteLength,
      ) as ArrayBuffer;
      return { relPath: f.relPath, bytes: buf };
    });

    worker.postMessage(
      {
        type: "init",
        engineUrl,
        romBytes: romCopy,
        diskSAB,
        dirtyBitmapSAB,
        framebufferSAB,
        controlSAB,
        etherSAB,
        clipboardSAB,
        cdCtrlSAB,
        cdImageSAB,
        audioPort: audio.port,
        ramsize,
        screenW: prefW,
        screenH: prefH,
        extraDisks: extraPayload,
        extfsSeed: seedPayload,
        xpram: latestXpram.slice().buffer,
        etherAddress: etherAddress ? Array.from(etherAddress) : null,
        engineLog: ENGINE_LOG || DISK_DEBUG,
        diskDebug: DISK_DEBUG,
      },
      [audio.port],
    );

    const raiseEtherIrq = () => {
      if (!tryAcquireUiLock(control)) {
        etherIrqPending = true;
        return;
      }
      try {
        Atomics.store(control, INPUT.ethernetInterruptFlag, 1);
        etherIrqPending = false;
      } finally {
        releaseUiLock(control);
      }
    };

    const tick = () => {
      if (!alive) return;
      if (etherIrqPending) raiseEtherIrq();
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

    // Infinite Mac input queue: coalesce events under the UI lock and retry if
    // the emul holds it. A naive withLock that sets mouseButtonState=-1 on every
    // mousemove was clobbering pending mousedown/up (clicks dropped → double-
    // click broken; felt like the mouse "froze").
    type InputEv =
      | { type: "mousemove"; x: number; y: number }
      | { type: "mousedown" }
      | { type: "mouseup" }
      | { type: "keydown"; mkc: number }
      | { type: "keyup"; mkc: number };
    const inputQueue: InputEv[] = [];
    let inputFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushInput = () => {
      inputFlushTimer = null;
      if (!inputQueue.length || paused) return;
      if (!tryAcquireUiLock(control)) {
        inputFlushTimer = setTimeout(flushInput, 0);
        return;
      }
      try {
        let hasPos = false;
        let x = 0;
        let y = 0;
        let button = -1; // -1 = no change this batch
        let hasKey = false;
        let keyCode = 0;
        let keyState = 0;
        // Coalesce moves to the latest position; at most one button change and
        // one key event per flush so a down+up in the same tick isn't collapsed
        // to "up" (which drops the click and breaks double-click).
        let i = 0;
        for (; i < inputQueue.length; i++) {
          const ev = inputQueue[i];
          if (!ev) throw new Error("Basilisk input queue entry is missing");
          if (ev.type === "mousemove") {
            hasPos = true;
            x = ev.x;
            y = ev.y;
          } else if (ev.type === "mousedown" || ev.type === "mouseup") {
            if (button !== -1) break;
            button = ev.type === "mousedown" ? 1 : 0;
          } else {
            if (hasKey) break;
            hasKey = true;
            keyCode = ev.mkc;
            keyState = ev.type === "keydown" ? 1 : 0;
          }
        }
        inputQueue.splice(0, i);
        if (hasPos) {
          Atomics.store(control, INPUT.mousePositionX, x);
          Atomics.store(control, INPUT.mousePositionY, y);
          Atomics.store(control, INPUT.mousePositionFlag, 1);
        }
        Atomics.store(control, INPUT.mouseButtonState, button);
        if (hasKey) {
          Atomics.store(control, INPUT.keyCode, keyCode);
          Atomics.store(control, INPUT.keyState, keyState);
          Atomics.store(control, INPUT.keyEventFlag, 1);
        }
      } finally {
        releaseUiLock(control);
      }
      if (inputQueue.length) inputFlushTimer = setTimeout(flushInput, 0);
    };

    const enqueueInput = (ev: InputEv) => {
      inputQueue.push(ev);
      if (!inputFlushTimer) inputFlushTimer = setTimeout(flushInput, 0);
    };

    const macXY = (clientX: number, clientY: number): [number, number] => {
      const r = canvas.measure();
      const w = screenW || prefW;
      const h = screenH || prefH;
      return [
        Math.round(((clientX - r.left) / r.width) * w),
        Math.round(((clientY - r.top) / r.height) * h),
      ];
    };

    const onMove = (clientX: number, clientY: number) => {
      if (paused) return;
      const [x, y] = macXY(clientX, clientY);
      enqueueInput({ type: "mousemove", x, y });
    };

    const onBtn = (down: boolean, clientX: number, clientY: number) => {
      if (paused) return;
      // Always stamp position with the button event — a click without a prior
      // mousemove (or after a coalesce race) still lands where the user clicked.
      const [x, y] = macXY(clientX, clientY);
      enqueueInput({ type: "mousemove", x, y });
      enqueueInput({ type: down ? "mousedown" : "mouseup" });
    };

    // Guest draws its own Mac cursor (absolute mouse). Hide the host cursor over
    // the canvas so only one arrow shows — same as QEMU usb-tablet absPointer.
    // Bare `none` is intentional: the guest owns the cursor, so the pixelart
    // cursor-var rule doesn't apply (see qemu.ts).
    canvas.cursor("none");
    canvas.onPointer((event) => {
      if (event.phase === "move") onMove(event.clientX, event.clientY);
      else if (event.phase === "down") {
        canvas.capturePointer(event.pointerId);
        canvas.focus();
        onBtn(true, event.clientX, event.clientY);
      } else if (event.phase === "up" || event.phase === "cancel")
        onBtn(false, event.clientX, event.clientY);
    });
    canvas.onRightClick(() => ({ type: "prevent-default" }));
    widgetKernel(canvas).onKeyEvent((event) => {
      if (paused) return;
      const mkc = toMacKeyCode(event.code);
      if (mkc == null) return;
      enqueueInput({ type: event.kind === "down" ? "keydown" : "keyup", mkc });
      return { type: "prevent-default" };
    });

    // Audio PCM arrives on the MessagePort (audio bridge); pulse LED when the
    // AudioContext is marked running after a gesture.
    void onAudioActivity;

    function collectDirtyBlocks(): BasiliskDirtyBlock[] {
      const disk = new Uint8Array(diskSAB);
      const blocks: BasiliskDirtyBlock[] = [];
      const nBlocks = Math.ceil(disk.byteLength / DISK_BLOCK_SIZE);
      for (let i = 0; i < nBlocks; i++) {
        if (((dirtyBits[i >> 3] ?? 0) & (1 << (i & 7))) !== 0) {
          const off = i * DISK_BLOCK_SIZE;
          const end = Math.min(off + DISK_BLOCK_SIZE, disk.byteLength);
          const data = new Uint8Array(DISK_BLOCK_SIZE);
          data.set(disk.subarray(off, end));
          blocks.push({ index: i, data });
        }
      }
      return blocks;
    }

    async function waitMediaAck(timeoutMs = 5000): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => {
          mediaResolve = null;
          reject(new Error("CD media op timed out"));
        }, timeoutMs);
        mediaResolve = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }

    return {
      pause() {
        paused = true;
        Atomics.store(control, INPUT.paused, 1);
      },
      resume() {
        paused = false;
        Atomics.store(control, INPUT.paused, 0);
        Atomics.notify(control, INPUT.paused);
      },
      reset() {
        // Basilisk has no Mini-vMac-style MKC_Reset; soft-reset is a follow-up.
      },
      readDisk(index: number = 0): Promise<Uint8Array | null> {
        if (index !== 0) return Promise.resolve(null);
        return Promise.resolve(new Uint8Array(diskSAB).slice());
      },
      readDirtyBlocks(): BasiliskDirtyBlock[] {
        return collectDirtyBlocks();
      },
      readXpram(): Uint8Array {
        return latestXpram.slice();
      },
      async insertCd(image: ArrayBuffer) {
        if (image.byteLength > CD_MAX_BYTES) {
          throw new Error(`CD image too large (max ${String(CD_MAX_BYTES)} bytes)`);
        }
        // Wait for idle mailbox.
        const start = Date.now();
        while (Atomics.load(cdCtrl, CD_CTRL.op) === CD_OP.INSERT) {
          if (Date.now() - start > 5000) throw new Error("CD mailbox busy");
          await new Promise((r) => setTimeout(r, 20));
        }
        cdImage.fill(0);
        cdImage.set(new Uint8Array(image));
        Atomics.store(cdCtrl, CD_CTRL.size, image.byteLength);
        Atomics.store(cdCtrl, CD_CTRL.op, CD_OP.INSERT);
        Atomics.notify(control, INPUT.lock);
        await waitMediaAck();
      },
      async ejectCd() {
        Atomics.store(cdCtrl, CD_CTRL.op, CD_OP.EJECT);
        Atomics.notify(control, INPUT.lock);
        await waitMediaAck();
      },
      pushClipboard(text: string) {
        writeClipboardBuffer(clipboardSAB, text);
      },
      receiveEthernet(frameBytes: Uint8Array) {
        if (!etherWriter.push(frameBytes)) return;
        raiseEtherIrq();
      },
      getEthernetMac() {
        return etherMac;
      },
      markAudioRunning() {
        Atomics.store(control, INPUT.audioContextRunningFlag, 1);
      },
      onStopped(cb) {
        if (alive) stoppedListeners.push(cb);
      },
      destroy() {
        return (destruction ??= (async () => {
          cancelPoll?.();
          if (!alive && stoppedFiles) {
            // main() already returned: nothing will answer a stop request.
            audio.stop();
            await owner.dispose();
            return stoppedFiles;
          }
          alive = false;
          const flushP = new Promise<BasiliskExtfsFile[]>((resolve) => {
            const t = setTimeout(() => {
              extfsFlushResolve = null;
              resolve([]);
            }, 3000);
            extfsFlushResolve = (files) => {
              clearTimeout(t);
              resolve(files);
            };
          });
          Atomics.store(control, INPUT.stopFlag, 1);
          Atomics.store(control, INPUT.paused, 0);
          Atomics.notify(control, INPUT.paused);
          Atomics.notify(control, INPUT.lock);
          const files = await flushP;
          Atomics.store(control, INPUT.running, 0);
          Atomics.notify(control, INPUT.running);
          if (inputFlushTimer) clearTimeout(inputFlushTimer);
          inputQueue.length = 0;
          audio.stop();
          await owner.dispose();
          return files;
        })());
      },
    };
  });
}
