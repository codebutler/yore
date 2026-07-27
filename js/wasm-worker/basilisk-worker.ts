// basilisk-worker.ts — Web Worker host for Basilisk II's workerApi.
// Mirrors emulator-worker.ts (Mini vMac) but uses Infinite Mac's SAB layout,
// cyclical input lock, idleWait/sleep(seconds), and richer disks.* API.
import {
  INPUT,
  DISK_BLOCK_SIZE,
  tryAcquireEmulLock,
  releaseEmulLock,
} from "./basilisk-protocol.ts";
import { buildBasiliskPrefs } from "./basilisk-prefs.ts";

let control: Int32Array;
let frame: Uint8Array;
let dirtyBits: Uint8Array;
let disks: Array<{ name: string; bytes: Uint8Array }> = [];
let lastDiskAct = 0;

function noteDiskActivity(): void {
  const t = Date.now();
  if (t - lastDiskAct < 100) return;
  lastDiskAct = t;
  self.postMessage({ type: "disk-activity", kind: "hdd", id: "root" });
}

function markDirty(start: number, count: number): void {
  const end = start + count;
  const first = Math.floor(start / DISK_BLOCK_SIZE);
  const last = Math.floor((end - 1) / DISK_BLOCK_SIZE);
  for (let b = first; b <= last; b++) {
    dirtyBits[b >> 3] |= 1 << (b & 7);
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") void boot(m);
};

async function boot({
  engineUrl,
  romBytes,
  diskSAB,
  dirtyBitmapSAB,
  framebufferSAB,
  controlSAB,
  ramsize,
  screenW,
  screenH,
  extraDisks,
}: {
  engineUrl: string;
  romBytes: ArrayBuffer;
  diskSAB: SharedArrayBuffer;
  dirtyBitmapSAB: SharedArrayBuffer;
  framebufferSAB: SharedArrayBuffer;
  controlSAB: SharedArrayBuffer;
  ramsize?: number;
  screenW?: number;
  screenH?: number;
  /** Read-only side disks: [{ name, bytes: ArrayBuffer }] */
  extraDisks?: Array<{ name: string; bytes: ArrayBuffer }>;
}) {
  control = new Int32Array(controlSAB);
  frame = new Uint8Array(framebufferSAB);
  dirtyBits = new Uint8Array(dirtyBitmapSAB);
  disks = [{ name: "/disk0", bytes: new Uint8Array(diskSAB) }];
  const extraPaths: string[] = [];
  for (const d of extraDisks ?? []) {
    disks.push({ name: d.name, bytes: new Uint8Array(d.bytes) });
    extraPaths.push(d.name);
  }
  Atomics.store(control, INPUT.running, 1);
  Atomics.store(control, INPUT.mouseButtonState, -1);

  const rom = new Uint8Array(romBytes);
  const prefs = buildBasiliskPrefs({
    ramsize,
    screenW,
    screenH,
    nosound: true,
    extraDisks: extraPaths,
  });

  interface EmuModule {
    arguments: string[];
    preRun: (() => void)[];
    onExit: () => void;
    FS: {
      mkdir: (path: string) => void;
      createDataFile: (
        parent: string,
        name: string,
        data: Uint8Array,
        canRead: boolean,
        canWrite: boolean,
        canOwn?: boolean,
      ) => void;
    };
    HEAPU8: Uint8Array;
  }

  const module = {
    arguments: ["--config", "prefs"],
    preRun: [
      () => {
        try {
          module.FS.mkdir("/Shared");
        } catch {
          /* exists */
        }
        module.FS.createDataFile("/", "rom", rom, true, false);
        module.FS.createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
      },
    ],
    onExit: () => self.postMessage({ type: "exit" }),
  } as EmuModule;

  (self as unknown as { workerApi: unknown }).workerApi = {
    InputBufferAddresses: {
      globalLockAddr: INPUT.lock,
      mousePositionFlagAddr: INPUT.mousePositionFlag,
      mousePositionXAddr: INPUT.mousePositionX,
      mousePositionYAddr: INPUT.mousePositionY,
      mouseButtonStateAddr: INPUT.mouseButtonState,
      mouseButton2StateAddr: INPUT.mouseButton2State,
      mouseDeltaXAddr: INPUT.mouseDeltaX,
      mouseDeltaYAddr: INPUT.mouseDeltaY,
      keyEventFlagAddr: INPUT.keyEventFlag,
      keyCodeAddr: INPUT.keyCode,
      keyStateAddr: INPUT.keyState,
      keyModifiersAddr: INPUT.keyModifiers,
      stopFlagAddr: INPUT.stopFlag,
      ethernetInterruptFlagAddr: INPUT.ethernetInterruptFlag,
      audioContextRunningFlagAddr: INPUT.audioContextRunningFlag,
      speedFlagAddr: INPUT.speedFlag,
      speedAddr: INPUT.speed,
      useMouseDeltasFlagAddr: INPUT.useMouseDeltasFlag,
      useMouseDeltasAddr: INPUT.useMouseDeltas,
      pausedAddr: INPUT.paused,
    },

    getInputValue: (addr: number) => Atomics.load(control, addr),

    acquireInputLock: (_instructionCount?: number) => {
      const got = tryAcquireEmulLock(control);
      if (!got) return 0;
      // Honor host pause: block until unpaused.
      if (Atomics.load(control, INPUT.paused) === 1) {
        Atomics.wait(control, INPUT.paused, 1);
      }
      return 1;
    },

    releaseInputLock: () => releaseEmulLock(control),

    idleWait: () => {
      // Sleep until the UI posts READY_FOR_EMUL_THREAD or ~14ms elapses.
      const r = Atomics.wait(control, INPUT.lock, 0 /* READY_FOR_UI_THREAD */, 14);
      return r === "ok";
    },

    sleep: (timeSeconds: number) => {
      const ms = Math.max(0, (timeSeconds || 0) * 1000);
      // Park on a never-changing word; timeout wakes us.
      Atomics.wait(control, INPUT.running, 1, ms);
    },

    didOpenVideo: (w: number, h: number) => {
      Atomics.store(control, INPUT.screenW, w);
      Atomics.store(control, INPUT.screenH, h);
      self.postMessage({ type: "video", w, h });
    },

    blit: (ptr: number, len: number) => {
      if (!len) {
        Atomics.store(control, INPUT.frameReady, 1);
        return;
      }
      // HEAPU8 is attached to `module` by the emscripten factory before main().
      frame.set(module.HEAPU8.subarray(ptr, ptr + len), 0);
      Atomics.store(control, INPUT.frameReady, 1);
    },

    disks: {
      open: (name: string) => disks.findIndex((d) => d.name === name),
      size: (id: number) => (disks[id] ? disks[id].bytes.length : -1),
      isMediaPresent: (id: number) => (disks[id] ? 1 : 0),
      isFixedDisk: (_id: number) => 1,
      eject: (_id: number) => {},
      close: (_id: number) => {},
      read: (id: number, ptr: number, start: number, count: number) => {
        if (!disks[id]) return 0;
        const n = Math.min(count, disks[id].bytes.length - start);
        if (n <= 0) return 0;
        module.HEAPU8.set(disks[id].bytes.subarray(start, start + n), ptr);
        noteDiskActivity();
        return n;
      },
      write: (id: number, ptr: number, start: number, count: number) => {
        if (!disks[id]) return 0;
        // Only the boot disk (id 0) is writable / dirty-tracked.
        if (id !== 0) return 0;
        const n = Math.min(count, disks[id].bytes.length - start);
        if (n <= 0) return 0;
        disks[id].bytes.set(module.HEAPU8.subarray(ptr, ptr + n), start);
        markDirty(start, n);
        noteDiskActivity();
        return n;
      },
      consumeDiskImagePath: () => undefined,
      consumeDiskName: () => null,
    },

    // Audio muted in prefs; still stub so a rogue open doesn't trap.
    didOpenAudio: () => {},
    enqueueAudio: () => 0,
    audioBufferSize: () => 0,

    etherSeed: () => (Math.random() * 0x100000000) >>> 0,
    etherInit: (_mac: string) => {},
    etherWrite: (_dest: string, _ptr: number, _len: number) => {},
    etherRead: (_ptr: number, _max: number) => 0,

    getClipboardText: () => "",
    setClipboardText: (_t: string) => {},
  };

  const { default: emulator } = await import(engineUrl);
  // Do NOT await — emulator(module) starts the blocking main loop.
  emulator(module);
}
