// basilisk-worker.ts — Web Worker host for Basilisk II's workerApi.
// Mirrors emulator-worker.ts (Mini vMac) but uses Infinite Mac's SAB layout,
// cyclical input lock, idleWait/sleep(seconds), and richer disks.* API.
// Host→guest paths that the blocked emul thread must read (ether RX, clipboard,
// CD media, ExtFS seed) arrive via SharedArrayBuffer; guest→host uses postMessage.
import {
  type BasiliskWorkerEvent,
  INPUT,
  DISK_BLOCK_SIZE,
  tryAcquireEmulLock,
  releaseEmulLock,
} from "./basilisk-protocol.ts";
import { buildBasiliskPrefs } from "./basilisk-prefs.ts";
import { createEtherRingReader } from "./basilisk-ether-ring.ts";
import { readClipboardText } from "./basilisk-clipboard.ts";
import { CD_CTRL, CD_OP, CD_MAX_BYTES } from "./basilisk-cd-mailbox.ts";
import { prepareEmscriptenWorker } from "./emscripten-worker-env.ts";
import { createAudioPacer } from "./basilisk-audio-pacer.ts";
import { XPRAM_PATH, applyPramReport, isXpramImage, sameBytes } from "./basilisk-xpram.ts";

const CDROM_NAME = "/cdrom0";

/** Worker postMessage with transfer list (DOM typings bind bare postMessage to Window). */
function postToHost(msg: BasiliskWorkerEvent, transfer?: Transferable[]): void {
  const w = self as unknown as {
    postMessage: (m: unknown, t?: Transferable[]) => void;
  };
  if (transfer) w.postMessage(msg, transfer);
  else w.postMessage(msg);
}

interface DiskSlot {
  name: string;
  bytes: Uint8Array;
  /** Removable optical drive (empty until insert). */
  removable?: boolean;
}

let control: Int32Array;
let frame: Uint8Array;
let dirtyBits: Uint8Array;
let disks: DiskSlot[] = [];
let lastDiskAct = 0;
let diskDebug = false;
const diskWriteCounts = new Map<string, { ok: number; refused: number }>();
function traceDiskWrite(id: number, start: number, count: number, n: number): void {
  if (!diskDebug) return;
  const name = disks[id]?.name ?? `#${String(id)}`;
  const c = diskWriteCounts.get(name) ?? { ok: 0, refused: 0 };
  if (n === count) c.ok++;
  else c.refused++;
  diskWriteCounts.set(name, c);
  if (n !== count || id !== 0)
    postToHost({
      type: "engine-log",
      line: `[basilisk-disk] write ${name} @${String(start)} +${String(count)} -> ${String(n)} (ok ${String(c.ok)}, refused ${String(c.refused)})`,
    });
}
let audioPort: MessagePort | null = null;
let etherRead: ((dest: Uint8Array) => number) | null = null;
/** Max frames drained per EtherInterrupt burst — prevents a vnet flood from
 *  trapping the emul thread in ether_js.cpp's while(etherRead) loop. */
let etherReadBudget = 0;
let clipboardSAB: SharedArrayBuffer | null = null;
let cdCtrl: Int32Array | null = null;
let cdImage: Uint8Array | null = null;
let moduleFS: EmuFS | null = null;
/** Last XPRAM image posted to the host, and when the file was last checked. */
let xpramPosted: Uint8Array | null = null;
let xpramCheckedAt = 0;
/** The engine's XPRAM as best known: the file as last read, plus the bytes
 *  its once-a-second report has said changed since (applyPramReport). */
let xpramLive: Uint8Array | null = null;
/** The file's bytes when last read, so an unchanged file never overrides the
 *  report's newer bytes. */
let xpramFile: Uint8Array | null = null;
const XPRAM_CHECK_MS = 1000;

const ETHER_READ_BURST = 32;
/** Paces the guest's audio interrupts in real time. It replaced a gate that
 *  reported the buffer full until a user gesture unlocked the AudioContext
 *  (so AudioRefresh would not spam INTFLAG_AUDIO through Welcome to
 *  Macintosh), and a queued estimate that never drained: both left a playing
 *  sound waiting forever, which hung the improper-shutdown alert. */
const audioPacer = createAudioPacer();

interface EmuFS {
  mkdir: (path: string) => void;
  createDataFile: (
    parent: string,
    name: string,
    data: Uint8Array,
    canRead: boolean,
    canWrite: boolean,
    canOwn?: boolean,
  ) => void;
  readdir: (path: string) => string[];
  isDir: (mode: number) => boolean;
  isFile: (mode: number) => boolean;
  stat: (path: string) => { mode: number; size: number };
  readFile: (path: string) => Uint8Array;
  analyzePath: (path: string) => { exists: boolean };
}

function noteDiskActivity(kind: "hdd" | "cdrom" = "hdd"): void {
  const t = Date.now();
  if (t - lastDiskAct < 100) return;
  lastDiskAct = t;
  postToHost({
    type: "disk-activity",
    kind,
    id: kind === "cdrom" ? "cdrom0" : "root",
  });
}

function markDirty(start: number, count: number): void {
  const end = start + count;
  const first = Math.floor(start / DISK_BLOCK_SIZE);
  const last = Math.floor((end - 1) / DISK_BLOCK_SIZE);
  for (let b = first; b <= last; b++) {
    const byteIndex = b >> 3;
    dirtyBits[byteIndex] = (dirtyBits[byteIndex] ?? 0) | (1 << (b & 7));
  }
}

function ensureDir(fs: EmuFS, path: string): void {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    try {
      fs.mkdir(cur);
    } catch {
      /* exists */
    }
  }
}

function drainCdMailbox(): void {
  if (!cdCtrl || !cdImage) return;
  const op = Atomics.load(cdCtrl, CD_CTRL.op);
  if (op === CD_OP.INSERT) {
    const size = Atomics.load(cdCtrl, CD_CTRL.size);
    const slot = disks.find((d) => d.name === CDROM_NAME);
    if (!slot || size <= 0 || size > CD_MAX_BYTES) {
      Atomics.store(cdCtrl, CD_CTRL.op, CD_OP.ERROR);
      return;
    }
    slot.bytes = cdImage.subarray(0, size);
    Atomics.store(cdCtrl, CD_CTRL.present, 1);
    Atomics.store(cdCtrl, CD_CTRL.op, CD_OP.ACK);
    postToHost({ type: "cd-ack", op: "insert" });
  } else if (op === CD_OP.EJECT) {
    const slot = disks.find((d) => d.name === CDROM_NAME);
    if (slot) slot.bytes = new Uint8Array(0);
    Atomics.store(cdCtrl, CD_CTRL.present, 0);
    Atomics.store(cdCtrl, CD_CTRL.op, CD_OP.ACK);
    postToHost({ type: "cd-ack", op: "eject" });
  }
}

/** Post the engine's XPRAM file to the host when it changed (basilisk-xpram.ts).
 *  The emulator thread never returns to onmessage, so the worker pushes. */
function checkXpram(): void {
  const fs = moduleFS;
  const now = Date.now();
  if (!fs || now - xpramCheckedAt < XPRAM_CHECK_MS) return;
  xpramCheckedAt = now;
  try {
    if (fs.analyzePath(XPRAM_PATH).exists) {
      const file = fs.readFile(XPRAM_PATH);
      if (isXpramImage(file) && !sameBytes(file, xpramFile)) {
        xpramFile = file.slice();
        xpramLive = file.slice();
      }
    }
  } catch {
    /* keep what the report said */
  }
  const bytes = xpramLive;
  if (!isXpramImage(bytes) || sameBytes(bytes, xpramPosted)) return;
  xpramPosted = bytes.slice();
  const copy = bytes.slice();
  postToHost({ type: "xpram", bytes: copy }, [copy.buffer]);
}

/** Hands the host everything ExtFS left in /Shared: every regular file,
 *  empty ones and the engine's .finf/.rsrc helpers included (a resource-only
 *  file is an empty data file plus its .rsrc helper), and every directory,
 *  so the host can tell a folder's Finder info from a file's
 *  (basilisk-extfs-seed.ts foldExtfsFiles). */
function flushExtfs(): void {
  const fs = moduleFS;
  if (!fs) {
    postToHost({ type: "extfs-flush", files: [], dirs: [] });
    return;
  }
  const files: Array<{ relPath: string; bytes: ArrayBuffer }> = [];
  const dirs: string[] = [];
  const walk = (dir: string, prefix: string) => {
    let names: string[];
    try {
      names = fs.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "." || name === "..") continue;
      const path = dir === "/" ? `/${name}` : `${dir}/${name}`;
      let st: { mode: number; size: number };
      try {
        st = fs.stat(path);
      } catch {
        continue;
      }
      const rel = prefix ? `${prefix}/${name}` : name;
      if (fs.isDir(st.mode)) {
        dirs.push(rel);
        walk(path, rel);
      } else if (fs.isFile(st.mode) && st.size <= 2 * 1024 * 1024) {
        try {
          const data = fs.readFile(path);
          const copy = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength,
          ) as ArrayBuffer;
          files.push({ relPath: rel, bytes: copy });
        } catch {
          /* skip */
        }
      }
    }
  };
  walk("/Shared", "");
  const transfer = files.map((f) => f.bytes);
  postToHost({ type: "extfs-flush", files, dirs }, transfer);
}

function reportBootFailure(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

self.onmessage = (e: MessageEvent<Parameters<typeof boot>[0] & { type: string }>) => {
  const m = e.data;
  if (m.type === "init") boot(m).catch(reportBootFailure);
};

async function boot({
  engineUrl,
  romBytes,
  diskSAB,
  dirtyBitmapSAB,
  framebufferSAB,
  controlSAB,
  etherSAB,
  clipboardSAB: clipSAB,
  cdCtrlSAB,
  cdImageSAB,
  audioPort: ap,
  ramsize,
  screenW,
  screenH,
  extraDisks,
  extfsSeed,
  xpram,
  etherAddress,
  engineLog,
  diskDebug: diskDbg,
}: {
  engineUrl: string;
  romBytes: ArrayBuffer;
  diskSAB: SharedArrayBuffer;
  dirtyBitmapSAB: SharedArrayBuffer;
  framebufferSAB: SharedArrayBuffer;
  controlSAB: SharedArrayBuffer;
  etherSAB?: SharedArrayBuffer;
  clipboardSAB?: SharedArrayBuffer;
  cdCtrlSAB?: SharedArrayBuffer;
  cdImageSAB?: SharedArrayBuffer;
  audioPort?: MessagePort;
  ramsize?: number;
  screenW?: number;
  screenH?: number;
  /** Read-only side disks: [{ name, bytes: ArrayBuffer }] */
  extraDisks?: Array<{ name: string; bytes: ArrayBuffer }>;
  /** Files to seed under /Shared at preRun. */
  extfsSeed?: Array<{ relPath: string; bytes: ArrayBuffer }>;
  /** The VM's saved parameter RAM, written where the engine loads it. */
  xpram?: ArrayBuffer;
  /** The machine's Ethernet address, 6 bytes; null draws a random one. */
  etherAddress?: number[] | null;
  /** Forward the engine's stdout/stderr to the page (`yore.machines.basiliskLog`). */
  engineLog?: boolean;
  /** Log non-boot-disk and refused writes (`yore.machines.basiliskDiskDebug`). */
  diskDebug?: boolean;
}) {
  diskDebug = diskDbg === true;
  control = new Int32Array(controlSAB);
  frame = new Uint8Array(framebufferSAB);
  dirtyBits = new Uint8Array(dirtyBitmapSAB);
  audioPort = ap ?? null;
  clipboardSAB = clipSAB ?? null;
  if (etherSAB) {
    const reader = createEtherRingReader(etherSAB);
    etherRead = reader.pop.bind(reader);
  }
  if (cdCtrlSAB) cdCtrl = new Int32Array(cdCtrlSAB);
  if (cdImageSAB) cdImage = new Uint8Array(cdImageSAB);

  disks = [{ name: "/disk0", bytes: new Uint8Array(diskSAB) }];
  const extraPaths: string[] = [];
  for (const d of extraDisks ?? []) {
    disks.push({ name: d.name, bytes: new Uint8Array(d.bytes) });
    extraPaths.push(d.name);
  }
  // Empty removable CD slot — Basilisk opens it at boot via prefs `cdrom`.
  disks.push({ name: CDROM_NAME, bytes: new Uint8Array(0), removable: true });
  if (diskDebug)
    for (const [id, d] of disks.entries())
      postToHost({
        type: "engine-log",
        line: `[basilisk-disk] disk ${String(id)} ${d.name} ${String(d.bytes.length)} B ${id === 0 ? "writable" : "writes refused"}`,
      });

  Atomics.store(control, INPUT.running, 1);
  Atomics.store(control, INPUT.mouseButtonState, -1);

  const rom = new Uint8Array(romBytes);
  const prefs = buildBasiliskPrefs({
    ramsize,
    screenW,
    screenH,
    nosound: false,
    nocdrom: false,
    cdromPath: CDROM_NAME,
    extraDisks: extraPaths,
  });

  interface EmuModule {
    wasmBinary?: Uint8Array;
    arguments: string[];
    preRun: (() => void)[];
    onExit: () => void;
    print: (line: string) => void;
    printErr?: (line: string) => void;
    FS: EmuFS;
    HEAPU8: Uint8Array<ArrayBuffer>;
  }

  const module = {
    arguments: ["--config", "prefs"],
    preRun: [
      () => {
        moduleFS = module.FS;
        try {
          module.FS.mkdir("/Shared");
        } catch {
          /* exists */
        }
        // Seed ExtFS from host /Home/Documents (and any other files the host sent).
        for (const f of extfsSeed ?? []) {
          const parts = f.relPath.split("/").filter(Boolean);
          if (!parts.length) continue;
          const fileName = parts.at(-1);
          if (fileName === undefined) throw new Error("ExtFS seed has no filename");
          const parent = parts.length === 1 ? "/Shared" : "/Shared/" + parts.slice(0, -1).join("/");
          ensureDir(module.FS, parent);
          try {
            module.FS.createDataFile(parent, fileName, new Uint8Array(f.bytes), true, true, true);
          } catch (e) {
            console.warn("[basilisk] extfs seed failed:", f.relPath, e);
          }
        }
        const savedXpram = xpram ? new Uint8Array(xpram) : null;
        if (isXpramImage(savedXpram)) {
          const slash = XPRAM_PATH.lastIndexOf("/");
          ensureDir(module.FS, XPRAM_PATH.slice(0, slash));
          module.FS.createDataFile(
            XPRAM_PATH.slice(0, slash),
            XPRAM_PATH.slice(slash + 1),
            savedXpram,
            true,
            true,
            true,
          );
          // Already the host's copy: only post when the engine changes it.
          xpramPosted = savedXpram.slice();
          xpramFile = savedXpram.slice();
          xpramLive = savedXpram.slice();
        }
        module.FS.createDataFile("/", "rom", rom, true, false);
        module.FS.createDataFile("/", "prefs", new TextEncoder().encode(prefs), true, false);
      },
    ],
    onExit: () => {
      engineStopped("onExit");
    },
    print: (line: string) => {
      if (xpramLive) applyPramReport(xpramLive, line);
      if (engineLog) postToHost({ type: "engine-log", line });
    },
    ...(engineLog
      ? {
          printErr: (line: string) => {
            postToHost({ type: "engine-log", line, err: true });
          },
        }
      : {}),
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
      etherReadBudget = ETHER_READ_BURST;
      // Honor host pause: block until unpaused.
      if (Atomics.load(control, INPUT.paused) === 1) {
        Atomics.wait(control, INPUT.paused, 1);
      }
      return 1;
    },

    releaseInputLock: () => {
      releaseEmulLock(control);
    },

    idleWait: () => {
      try {
        drainCdMailbox();
        checkXpram();
        if (Atomics.load(control, INPUT.stopFlag) === 1) {
          xpramCheckedAt = 0;
          checkXpram();
          flushExtfs();
          Atomics.store(control, INPUT.running, 0);
        }
        // Sleep until the UI posts READY_FOR_EMUL_THREAD or ~14ms elapses.
        const r = Atomics.wait(control, INPUT.lock, 0 /* READY_FOR_UI_THREAD */, 14);
        return r === "ok";
      } catch (err) {
        // idleWait is the main JS entry from the emul loop — never throw out.
        console.error("[basilisk] idleWait error", err);
        return false;
      }
    },

    sleep: (timeSeconds: number) => {
      drainCdMailbox();
      const ms = Math.max(0, (timeSeconds || 0) * 1000);
      // Park on a never-changing word; timeout wakes us.
      Atomics.wait(control, INPUT.running, 1, ms);
    },

    didOpenVideo: (w: number, h: number) => {
      Atomics.store(control, INPUT.screenW, w);
      Atomics.store(control, INPUT.screenH, h);
      postToHost({ type: "video", w, h });
    },

    blit: (ptr: number, len: number) => {
      if (!len) {
        Atomics.add(control, INPUT.frameSeq, 2);
        Atomics.store(control, INPUT.frameReady, 1);
        return;
      }
      // HEAPU8 is attached to `module` by the emscripten factory before main().
      if (len > frame.length || ptr < 0 || ptr + len > module.HEAPU8.length)
        throw new Error("Basilisk II published a framebuffer outside shared memory");
      Atomics.add(control, INPUT.frameSeq, 1);
      frame.set(module.HEAPU8.subarray(ptr, ptr + len), 0);
      // A failed copy leaves the sequence odd, so no partial frame is shown.
      Atomics.add(control, INPUT.frameSeq, 1);
      Atomics.store(control, INPUT.frameReady, 1);
    },

    disks: {
      open: (name: string) => disks.findIndex((d) => d.name === name),
      size: (id: number) => {
        if (!disks[id]) return -1;
        if (disks[id].removable && disks[id].bytes.length === 0) return 0;
        return disks[id].bytes.length;
      },
      isMediaPresent: (id: number) => {
        if (!disks[id]) return 0;
        if (disks[id].removable) return disks[id].bytes.length > 0 ? 1 : 0;
        return 1;
      },
      isFixedDisk: (id: number) => (disks[id]?.removable ? 0 : 1),
      eject: (id: number) => {
        if (!disks[id]?.removable) return;
        disks[id].bytes = new Uint8Array(0);
        if (cdCtrl) Atomics.store(cdCtrl, CD_CTRL.present, 0);
        postToHost({ type: "cd-ejected" });
      },
      close: (_id: number) => {},
      read: (id: number, ptr: number, start: number, count: number) => {
        if (!disks[id] || !disks[id].bytes.length) return 0;
        const n = Math.min(count, disks[id].bytes.length - start);
        if (n <= 0) return 0;
        module.HEAPU8.set(disks[id].bytes.subarray(start, start + n), ptr);
        noteDiskActivity(disks[id].removable ? "cdrom" : "hdd");
        return n;
      },
      write: (id: number, ptr: number, start: number, count: number) => {
        if (!disks[id]) return 0;
        // Only the boot disk (id 0) is writable / dirty-tracked.
        if (id !== 0) {
          traceDiskWrite(id, start, count, 0);
          return 0;
        }
        const n = Math.min(count, disks[id].bytes.length - start);
        traceDiskWrite(id, start, count, Math.max(0, n));
        if (n <= 0) return 0;
        disks[id].bytes.set(module.HEAPU8.subarray(ptr, ptr + n), start);
        markDirty(start, n);
        noteDiskActivity("hdd");
        return n;
      },
      consumeDiskImagePath: () => undefined,
      consumeDiskName: () => null,
    },

    didOpenAudio: (freq: number, format: number, channels: number) => {
      audioPacer.open(freq, format, channels);
      audioPort?.postMessage({ type: "open", freq, format, channels });
      // Host sets audioContextRunningFlag after ensureAudio / user gesture.
    },
    enqueueAudio: (ptr: number, len: number) => {
      if (len <= 0) return 0;
      // The guest's sound takes its real duration whether or not it can be
      // heard yet (basilisk-audio-pacer.ts): an alert's beep must finish.
      audioPacer.enqueue(len, performance.now());
      // Match Infinite Mac: don't post a buffer we can't play yet. Flooding
      // postMessage here during Welcome-to-Macintosh starves extension load.
      if (!Atomics.load(control, INPUT.audioContextRunningFlag) || !audioPort) return len;
      const bytes = module.HEAPU8.slice(ptr, ptr + len);
      audioPort.postMessage({ type: "pcm", bytes }, [bytes.buffer]);
      return len;
    },
    audioBufferSize: () => audioPacer.buffered(performance.now()),

    // Patch 0003: the engine asks for the machine's own address first and
    // falls back to etherSeed's random one when this answers 0.
    etherAddress: (ptr: number) => {
      if (!etherAddress || etherAddress.length !== 6) return 0;
      module.HEAPU8.set(etherAddress, ptr);
      return 1;
    },
    etherSeed: () => {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      const seed = buf[0];
      if (seed === undefined) throw new Error("Ethernet seed buffer is empty");
      return seed;
    },
    etherInit: (mac: string) => {
      postToHost({ type: "ether-init", mac });
    },
    etherWrite: (_dest: string, ptr: number, len: number) => {
      if (len <= 0) return;
      const frameBytes = module.HEAPU8.slice(ptr, ptr + len);
      postToHost({ type: "net-send", frame: frameBytes }, [frameBytes.buffer]);
    },
    etherRead: (ptr: number, max: number) => {
      if (!etherRead || etherReadBudget <= 0) return 0;
      etherReadBudget--;
      const dest = module.HEAPU8.subarray(ptr, ptr + max);
      return etherRead(dest);
    },

    getClipboardText: () => (clipboardSAB ? readClipboardText(clipboardSAB) : ""),
    setClipboardText: (t: string | null | undefined) => {
      postToHost({ type: "clip-out", text: t ?? "" });
    },
  };

  const namespace: unknown = await import(engineUrl);
  if (
    typeof namespace !== "object" ||
    namespace === null ||
    !("default" in namespace) ||
    typeof namespace.default !== "function"
  )
    throw new TypeError("Basilisk bundle did not publish its factory");
  const emulator = namespace.default;
  module.wasmBinary = await prepareEmscriptenWorker(engineUrl, "BasiliskII.wasm");
  // The factory runs main() inside its own promise: `run()` calls main and the
  // promise settles only after main returns. While the guest runs, its loop
  // blocks this worker and idleWait does the XPRAM check. main() returns when
  // the engine stops: the guest's Shut Down (the ROM's PowerOff trap is
  // patched to QuitEmulator) or an engine fatal error. QuitEmulator's
  // XPRAMExit writes the file a last time, and the glue never calls onExit
  // (it keeps the runtime alive), so this is the one place that sees it.
  Promise.resolve(Reflect.apply(emulator, undefined, [module]))
    .then(
      () => {
        engineStopped("main returned");
      },
      (err: unknown) => {
        engineStopped(`the engine failed: ${String(err)}`, true);
      },
    )
    .catch(reportBootFailure);
}

let engineHasStopped = false;
/** The engine's main() is over and idleWait will never run again: send the
 *  host the last PRAM and ExtFS state it would otherwise have pulled at
 *  destroy(), then say the machine is off. */
function engineStopped(reason: string, failed = false): void {
  if (engineHasStopped) return;
  engineHasStopped = true;
  if (Atomics.load(control, INPUT.stopFlag) === 1) return; // host already stopping it
  xpramCheckedAt = 0;
  checkXpram();
  flushExtfs();
  Atomics.store(control, INPUT.running, 0);
  postToHost({ type: "exit", reason, failed });
}
