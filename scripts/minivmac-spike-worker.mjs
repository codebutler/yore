// Throwaway boot proof — minimal worker host for the Mini vMac esc engine.
// Proves the wasm + the workerApi protocol before the real sdk/lib/emulator/internal/
// harness is built. Frames go to the main thread via postMessage (no SAB) to
// keep the proof's moving parts minimal; the production harness uses a SAB.
import emulator from "../vendor/minivmac/minivmac.mjs";

/** @typedef {{name:string,bytes:Uint8Array}} Disk */
/** @type {Disk[]} */
let disks = [];
/** @param {number} id @returns {Disk|undefined} */
const diskAt = (id) => (id >= 0 && id < disks.length ? disks[id] : undefined);
const yield_ = new Int32Array(new SharedArrayBuffer(4));

self.onmessage = (/** @type {MessageEvent<unknown>} */ e) => {
  const m = e.data;
  if (typeof m !== "object" || m === null || !("type" in m))
    throw new TypeError("Malformed Mini vMac message");
  if (m.type !== "init") return;
  if (
    !("disk" in m) ||
    (!(m.disk instanceof ArrayBuffer) && !(m.disk instanceof SharedArrayBuffer)) ||
    !("rom" in m) ||
    (!(m.rom instanceof ArrayBuffer) && !(m.rom instanceof SharedArrayBuffer))
  )
    throw new TypeError("Mini vMac init requires disk and ROM buffers");
  disks = [{ name: "/disk0", bytes: new Uint8Array(m.disk) }];
  const rom = new Uint8Array(m.rom);

  /** @type {{arguments:string[],preRun:(()=>void)[],FS?:unknown,HEAPU8?:unknown}} */
  const module = {
    arguments: [],
    preRun: [
      () => {
        const disk = diskAt(0);
        if (!disk) throw new Error("Mini vMac boot disk is absent");
        createDataFile("/", "rom", rom, true, false);
        createDataFile("/", "disk0", disk.bytes, true, true);
        const prefs = "rom /rom\ndisk /disk0\nscreen win/512/342\n";
        createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
      },
    ],
  };

  /** @param {string} parent @param {string} name @param {Uint8Array} bytes @param {boolean} readable @param {boolean} writable */
  function createDataFile(parent, name, bytes, readable, writable) {
    const fs = module.FS;
    if (
      typeof fs !== "object" ||
      fs === null ||
      !("createDataFile" in fs) ||
      typeof fs.createDataFile !== "function"
    )
      throw new Error("Mini vMac file system is not initialized");
    Reflect.apply(fs.createDataFile, fs, [parent, name, bytes, readable, writable]);
  }
  function heap() {
    const bytes = module.HEAPU8;
    if (!(bytes instanceof Uint8Array)) throw new Error("Mini vMac heap is not initialized");
    return bytes;
  }

  const workerApi = {
    InputBufferAddresses: { a: 0 },
    getInputValue: () => -1, // no input during the proof
    acquireInputLock: () => 1,
    releaseInputLock: () => {},
    /** @param {number} w @param {number} h */
    didOpenVideo: (w, h) => {
      self.postMessage({ type: "video", w, h });
    },
    /** @param {number} ptr @param {number} len */
    blit: (ptr, len) => {
      if (!len) return;
      const bytes = heap().slice(ptr, ptr + len); // copy out of the heap
      self.postMessage({ type: "frame", bytes }, [bytes.buffer]);
    },
    disks: {
      /** @param {string} name */
      open: (name) => disks.findIndex((d) => d.name === name),
      /** @param {number} id */
      size: (id) => diskAt(id)?.bytes.length ?? -1,
      /** @param {number} id @param {number} ptr @param {number} start @param {number} count */
      read: (id, ptr, start, count) => {
        const disk = diskAt(id);
        if (!disk) throw new Error("Mini vMac read has no disk");
        heap().set(disk.bytes.subarray(start, start + count), ptr);
        return count;
      },
      /** @param {number} id @param {number} ptr @param {number} start @param {number} count */
      write: (id, ptr, start, count) => {
        const disk = diskAt(id);
        if (!disk) throw new Error("Mini vMac write has no disk");
        disk.bytes.set(heap().subarray(ptr, ptr + count), start);
        return count;
      },
      close: () => {},
      consumeDiskName: () => null,
    },
    didOpenAudio: () => {},
    /** @param {number} _p @param {number} len */
    enqueueAudio: (_p, len) => len,
    /** @param {number} ms */
    sleep: (ms) => {
      Atomics.wait(yield_, 0, 0, Math.max(1, ms | 0)); // yield without spinning
    },
  };

  if (!Reflect.set(self, "workerApi", workerApi))
    throw new Error("Mini vMac worker API could not be installed");
  // Main blocks the worker; observe startup failure without awaiting the loop.
  emulator(module).catch((/** @type {unknown} */ error) => {
    self.postMessage({ type: "log", msg: `Mini vMac startup failed: ${String(error)}` });
  });
};
