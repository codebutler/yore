// basilisk-host.ts — main-thread side of the Basilisk II harness.
// Spawns basilisk-worker.ts, owns SABs, blits RGBA to canvas, forwards input
// via Infinite Mac's cyclical lock protocol.
import {
  INPUT,
  CONTROL_I32_LEN,
  DISK_BLOCK_SIZE,
  framebufferByteLength,
  dirtyBitmapByteLength,
  tryAcquireUiLock,
  releaseUiLock,
} from "./basilisk-protocol.ts";
import { toMacKeyCode } from "./keymap.ts";

export interface BasiliskDirtyBlock {
  index: number;
  data: Uint8Array;
}

export interface BasiliskEngineHandle {
  pause(): void;
  resume(): void;
  reset(): void;
  readDisk(index?: number): Promise<Uint8Array | null>;
  /** Dirty 4 KiB blocks since boot (host packs into CBHD). */
  readDirtyBlocks(): BasiliskDirtyBlock[];
  destroy(): void;
}

export async function startBasiliskEngine({
  engineUrl,
  canvas,
  romBytes,
  diskBytes,
  extraDisks,
  ramsize,
  screenW: prefW = 640,
  screenH: prefH = 480,
  maxW = 1024,
  maxH = 768,
  onDiskActivity,
}: {
  engineUrl: string;
  canvas: HTMLCanvasElement;
  romBytes: Uint8Array;
  diskBytes: Uint8Array;
  /** Read-only side volumes (e.g. Infinite HD stub). */
  extraDisks?: Array<{ name: string; bytes: Uint8Array }>;
  ramsize?: number;
  screenW?: number;
  screenH?: number;
  maxW?: number;
  maxH?: number;
  onDiskActivity?: () => void;
}): Promise<BasiliskEngineHandle> {
  const controlSAB = new SharedArrayBuffer(CONTROL_I32_LEN * 4);
  const framebufferSAB = new SharedArrayBuffer(framebufferByteLength(maxW, maxH));
  const control = new Int32Array(controlSAB);
  const frame = new Uint8ClampedArray(framebufferSAB);

  const diskSAB = new SharedArrayBuffer(diskBytes.length);
  new Uint8Array(diskSAB).set(diskBytes);
  const dirtyBitmapSAB = new SharedArrayBuffer(dirtyBitmapByteLength(diskBytes.length));
  const dirtyBits = new Uint8Array(dirtyBitmapSAB);

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  const pixelBuf = new Uint8ClampedArray(framebufferByteLength(maxW, maxH));

  const worker = new Worker(new URL("./basilisk-worker.ts", import.meta.url), {
    type: "module",
  });

  let screenW = 0;
  let screenH = 0;
  let raf = 0;
  let alive = true;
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

  worker.postMessage({
    type: "init",
    engineUrl,
    romBytes: romCopy,
    diskSAB,
    dirtyBitmapSAB,
    framebufferSAB,
    controlSAB,
    ramsize,
    screenW: prefW,
    screenH: prefH,
    extraDisks: extraPayload,
  });

  const tick = () => {
    if (!alive) return;
    if (!paused && screenW > 0 && screenH > 0) {
      if (Atomics.exchange(control, INPUT.frameReady, 0)) {
        const pixelCount = screenW * screenH * 4;
        pixelBuf.set(frame.subarray(0, pixelCount));
        const img = new ImageData(pixelBuf.subarray(0, pixelCount), screenW, screenH);
        ctx.putImageData(img, 0, 0);
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  const withLock = (fn: () => void) => {
    if (!tryAcquireUiLock(control)) return;
    try {
      fn();
    } finally {
      releaseUiLock(control);
    }
  };

  const macXY = (ev: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    const w = screenW || prefW;
    const h = screenH || prefH;
    return [
      Math.round(((ev.clientX - r.left) / r.width) * w),
      Math.round(((ev.clientY - r.top) / r.height) * h),
    ];
  };

  const onMove = (ev: MouseEvent) => {
    if (paused) return;
    withLock(() => {
      const [x, y] = macXY(ev);
      Atomics.store(control, INPUT.mousePositionX, x);
      Atomics.store(control, INPUT.mousePositionY, y);
      Atomics.store(control, INPUT.mousePositionFlag, 1);
      Atomics.store(control, INPUT.mouseButtonState, -1); // no button change
    });
  };

  const onBtn = (down: boolean) => {
    if (paused) return;
    withLock(() => Atomics.store(control, INPUT.mouseButtonState, down ? 1 : 0));
  };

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
        Atomics.store(control, INPUT.mouseButtonState, -1);
      });
    };

  const md = () => onBtn(true);
  const mu = () => onBtn(false);
  const kd = onKey(true);
  const ku = onKey(false);

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mousedown", md);
  window.addEventListener("mouseup", mu);
  canvas.tabIndex = 0;
  canvas.addEventListener("keydown", kd);
  canvas.addEventListener("keyup", ku);

  function collectDirtyBlocks(): BasiliskDirtyBlock[] {
    const disk = new Uint8Array(diskSAB);
    const blocks: BasiliskDirtyBlock[] = [];
    const nBlocks = Math.ceil(disk.byteLength / DISK_BLOCK_SIZE);
    for (let i = 0; i < nBlocks; i++) {
      if (dirtyBits[i >> 3] & (1 << (i & 7))) {
        const off = i * DISK_BLOCK_SIZE;
        const end = Math.min(off + DISK_BLOCK_SIZE, disk.byteLength);
        const data = new Uint8Array(DISK_BLOCK_SIZE);
        data.set(disk.subarray(off, end));
        blocks.push({ index: i, data });
      }
    }
    return blocks;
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
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      Atomics.store(control, INPUT.running, 0);
      Atomics.store(control, INPUT.paused, 0);
      Atomics.notify(control, INPUT.paused);
      Atomics.notify(control, INPUT.running);
      Atomics.notify(control, INPUT.lock);
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", md);
      window.removeEventListener("mouseup", mu);
      canvas.removeEventListener("keydown", kd);
      canvas.removeEventListener("keyup", ku);
      worker.terminate();
    },
  };
}
