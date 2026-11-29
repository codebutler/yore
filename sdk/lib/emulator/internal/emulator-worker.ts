// emulator-worker.js — runs an emscripten emulator engine and implements the
// global `workerApi` it calls (video blit, disk I/O, input, audio). Talks to
// the main thread over two SharedArrayBuffers defined in protocol.js.
//
// This is the engine-agnostic worker side of the harness; Mini vMac is the
// first user. The worker is started as a module worker ({type:"module"}).
//
// Message protocol:
//   init message:     { type:"init", engineUrl, romBytes, diskSAB,
//                       framebufferSAB, controlSAB, audioPort? }
//   (the disk is a shared SAB; the host snapshots it directly, no message)
//   video message:    { type:"video", w, h }   (worker → host)
//   exit message:     { type:"exit" }   (worker → host)
import { INPUT, type EmulatorInit, type EmulatorReply } from "./protocol.ts";

function send(message: EmulatorReply): void {
  self.postMessage(message);
}
import { prepareEmscriptenWorker } from "./emscripten-worker-env.ts";

/** @type {Int32Array} */ let control: Int32Array; // view on the control SAB
/** @type {Uint8Array} */ let frame: Uint8Array; // view on the framebuffer SAB
/** @type {Array<{name:string, bytes:Uint8Array}>} */ let disks: Array<{
  name: string;
  bytes: Uint8Array;
}> = [];
/** @type {MessagePort|null} */ let audioPort: MessagePort | null = null;

// Disk-activity LED throttle (host also throttles; keep the worker→host
// queue from flooding during sector storms). Outbound postMessage works
// even while the emulator loop is parked in Atomics.wait.
let lastDiskAct = 0;
function noteDiskActivity(): void {
  const t = Date.now();
  if (t - lastDiskAct < 100) return;
  lastDiskAct = t;
  send({ type: "disk-activity", kind: "hdd", id: "root" });
}

self.onmessage = (e: MessageEvent<EmulatorInit>) => {
  const m = e.data;
  // Boot failures remain uncaught worker failures, observed by the harness onerror.
  void boot(m);
  // No readDisk message: the disk is in a SharedArrayBuffer the host reads
  // directly. Once boot() starts the emulator, its main loop parks this thread
  // in Atomics.wait, so the worker never returns to its event loop to answer
  // messages anyway — a message-based snapshot could not be serviced.
};

/**
 * @param {{
 *   engineUrl: string,
 *   romBytes: ArrayBuffer,
 *   diskSAB: SharedArrayBuffer,
 *   framebufferSAB: SharedArrayBuffer,
 *   controlSAB: SharedArrayBuffer,
 *   audioPort?: MessagePort,
 * }} msg
 */
async function boot({
  engineUrl,
  romBytes,
  diskSAB,
  framebufferSAB,
  controlSAB,
  audioPort: ap,
}: EmulatorInit) {
  control = new Int32Array(controlSAB);
  frame = new Uint8Array(framebufferSAB);

  // The disk is a SharedArrayBuffer: disks[0].bytes is a view onto it, so guest
  // writes (disks.write) land in shared memory the host can snapshot live, and
  // a restored snapshot is fed back in via the same SAB. The name must match the
  // prefs path ("disk /disk0") so open("/disk0") finds index 0.
  disks = [{ name: "/disk0", bytes: new Uint8Array(diskSAB) }];
  audioPort = ap ?? null;

  Atomics.store(control, INPUT.running, 1);

  // Correction #4: MEMFS layout and prefs format proven by the spike boot.
  const rom = new Uint8Array(romBytes);
  const prefs = "rom /rom\ndisk /disk0\nscreen win/512/342\n";

  // Correction #2: pass a moduleArg object; DO NOT await emulator() — main()
  // is a blocking loop that never returns.
  interface EmuModule {
    wasmBinary?: Uint8Array;
    arguments: string[];
    preRun: (() => void)[];
    onExit: () => void;
    // Attached by the emscripten glue before any preRun callback runs —
    // absent on this literal (which only seeds the callbacks), so the cast
    // below is a known-safe assertion, not an `any` escape hatch.
    FS: {
      createDataFile: (
        parent: string,
        name: string,
        data: Uint8Array,
        canRead: boolean,
        canWrite: boolean,
      ) => void;
    };
    HEAPU8: Uint8Array;
  }
  const module = {
    arguments: [] as string[],
    preRun: [
      () => {
        module.FS.createDataFile("/", "rom", rom, true, false);
        const disk = disks[0];
        if (!disk) throw new Error("Emulator requires a boot disk");
        module.FS.createDataFile("/", "disk0", disk.bytes, true, true);
        module.FS.createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
      },
    ],
    onExit: () => {
      send({ type: "exit" });
    },
  } as EmuModule;

  // Expose workerApi BEFORE calling emulator() so any synchronous preRun or
  // early engine callback can reach it. Cast through unknown to bypass the
  // Window type — this file runs in a Worker context, not the main thread.
  (self as unknown as { workerApi: unknown }).workerApi = {
    // InputBufferAddresses maps the engine's EXACT field names (OSGLUESC.c reads
    // `InputBufferAddresses.mouseButtonStateAddr` etc. — note the `Addr` suffix)
    // to our protocol.js control-SAB indices. Using INPUT directly would expose
    // suffix-less keys, so the engine reads `undefined` → Atomics.load(control,
    // undefined) coerces to index 0 (the lock word) → every input field reads
    // the lock state (1 while held) → phantom permanent mouse-down + keys that
    // wedge the boot. The `Addr` names below are required, not cosmetic.
    InputBufferAddresses: {
      mouseButtonStateAddr: INPUT.mouseButtonState,
      mousePositionFlagAddr: INPUT.mousePositionFlag,
      mousePositionXAddr: INPUT.mousePositionX,
      mousePositionYAddr: INPUT.mousePositionY,
      keyEventFlagAddr: INPUT.keyEventFlag,
      keyCodeAddr: INPUT.keyCode,
      keyStateAddr: INPUT.keyState,
      speedFlagAddr: INPUT.speedFlag,
      speedAddr: INPUT.speed,
    },
    getInputValue: (/** @type {number} */ addr: number) => Atomics.load(control, addr),
    acquireInputLock: () => (Atomics.compareExchange(control, INPUT.lock, 0, 1) === 0 ? 1 : 0),
    releaseInputLock: () => Atomics.store(control, INPUT.lock, 0),

    didOpenVideo: (/** @type {number} */ w: number, /** @type {number} */ h: number) => {
      Atomics.store(control, INPUT.screenW, w);
      Atomics.store(control, INPUT.screenH, h);
      send({ type: "video", w, h });
    },

    // Correction #5: ptr/len point at a ready RGBA buffer in module.HEAPU8
    // (C side already expanded 1-bit → 32-bit, len = w*h*4). len===0 = no
    // change this tick — skip the copy.
    blit: (/** @type {number} */ ptr: number, /** @type {number} */ len: number) => {
      if (!len) return;
      if (len > frame.length || ptr < 0 || ptr + len > module.HEAPU8.length)
        throw new Error("Mini vMac published a framebuffer outside shared memory");
      Atomics.add(control, INPUT.frameSeq, 1);
      frame.set(module.HEAPU8.subarray(ptr, ptr + len), 0);
      // A failed copy leaves the sequence odd, so no partial frame is shown.
      Atomics.add(control, INPUT.frameSeq, 1);
      Atomics.store(control, INPUT.frameReady, 1);
    },

    disks: {
      // Correction #3: name is the full path string e.g. "/disk0".
      open: (/** @type {string} */ name: string) => disks.findIndex((d) => d.name === name),
      size: (/** @type {number} */ id: number) => (disks[id] ? disks[id].bytes.length : -1),
      read: (
        /** @type {number} */ id: number,
        /** @type {number} */ ptr: number,
        /** @type {number} */ start: number,
        /** @type {number} */ count: number,
      ) => {
        const disk = disks[id];
        if (!disk) return -1;
        module.HEAPU8.set(disk.bytes.subarray(start, start + count), ptr);
        noteDiskActivity();
        return count;
      },
      write: (
        /** @type {number} */ id: number,
        /** @type {number} */ ptr: number,
        /** @type {number} */ start: number,
        /** @type {number} */ count: number,
      ) => {
        const disk = disks[id];
        if (!disk) return -1;
        disk.bytes.set(module.HEAPU8.subarray(ptr, ptr + count), start);
        noteDiskActivity();
        return count;
      },
      close: () => {},
      consumeDiskName: () => null, // no hot-insert in v1
    },

    didOpenAudio: (
      /** @type {number} */ freq: number,
      /** @type {number} */ format: number,
      /** @type {number} */ channels: number,
    ) => audioPort?.postMessage({ type: "open", freq, format, channels }),

    enqueueAudio: (/** @type {number} */ ptr: number, /** @type {number} */ len: number) => {
      audioPort?.postMessage({ type: "pcm", bytes: module.HEAPU8.slice(ptr, ptr + len) });
      return len;
    },

    sleep: (/** @type {number} */ ms: number) => {
      // Block the worker thread (allowed off the main thread). The engine calls
      // this to yield; a timeout bounds the wait so input is still polled.
      Atomics.wait(control, INPUT.running, 1, Math.max(0, ms | 0));
    },
  };

  // Correction #1: the engine is an ES6 module factory (built with
  // -s MODULARIZE -s EXPORT_ES6 -s EXPORT_NAME=emulator -s ENVIRONMENT=worker).
  // Load via dynamic import — NOT importScripts. The worker is a module worker
  // so dynamic import() works correctly.
  module.wasmBinary = await prepareEmscriptenWorker(engineUrl, "minivmac-Plus.wasm");
  const loaded: unknown = await import(engineUrl);
  if (
    !loaded ||
    typeof loaded !== "object" ||
    !("default" in loaded) ||
    typeof loaded.default !== "function"
  )
    throw new TypeError("Emulator module must export its factory");
  const emulator = loaded.default as (options: EmuModule) => unknown;

  // Correction #2: do NOT await — emulator(module) starts the blocking main
  // loop that never returns. preRun fires synchronously before main().
  emulator(module);
}
