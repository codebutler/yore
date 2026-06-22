// Throwaway boot proof — minimal worker host for the Mini vMac esc engine.
// Proves the wasm + the workerApi protocol before the real js/wasm-worker/
// harness is built. Frames go to the main thread via postMessage (no SAB) to
// keep the proof's moving parts minimal; the production harness uses a SAB.
import emulator from "../vendor/minivmac/minivmac.mjs";

let mod = null;
let disks = [];
const yield_ = new Int32Array(new SharedArrayBuffer(4));

self.onmessage = (e) => {
  const m = e.data;
  if (m.type !== "init") return;
  disks = [{ name: "/disk0", bytes: new Uint8Array(m.disk) }];
  const rom = new Uint8Array(m.rom);

  const module = {
    arguments: [],
    preRun: [
      () => {
        module.FS.createDataFile("/", "rom", rom, true, false);
        module.FS.createDataFile("/", "disk0", disks[0].bytes, true, true);
        const prefs = "rom /rom\ndisk /disk0\nscreen win/512/342\n";
        module.FS.createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
      },
    ],
  };
  mod = module;

  self.workerApi = {
    InputBufferAddresses: { a: 0 },
    getInputValue: () => -1, // no input during the proof
    acquireInputLock: () => 1,
    releaseInputLock: () => {},
    didOpenVideo: (w, h) => self.postMessage({ type: "video", w, h }),
    blit: (ptr, len) => {
      if (!len) return;
      const bytes = module.HEAPU8.slice(ptr, ptr + len); // copy out of the heap
      self.postMessage({ type: "frame", bytes }, [bytes.buffer]);
    },
    disks: {
      open: (name) => disks.findIndex((d) => d.name === name),
      size: (id) => (disks[id] ? disks[id].bytes.length : -1),
      read: (id, ptr, start, count) => {
        module.HEAPU8.set(disks[id].bytes.subarray(start, start + count), ptr);
        return count;
      },
      write: (id, ptr, start, count) => {
        disks[id].bytes.set(module.HEAPU8.subarray(ptr, ptr + count), start);
        return count;
      },
      close: () => {},
      consumeDiskName: () => null,
    },
    didOpenAudio: () => {},
    enqueueAudio: (_p, len) => len,
    sleep: (ms) => {
      Atomics.wait(yield_, 0, 0, Math.max(1, ms | 0)); // yield without spinning
    },
  };

  emulator(module); // main loop blocks the worker — do NOT await
};
