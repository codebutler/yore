/* eslint-disable */
// @ts-nocheck — classic worker with intentional fake-DOM/Audio globals
// (self.window, self.document, self.AudioContext) around the emscripten
// glue; checkJs can't model these. Same posture as dosbox-worker.ts /
// scummvm-worker.ts.
//
// executor-worker.ts — hosts the Executor engine module OFF the browser main
// thread, inside this dedicated Web Worker (the Executor leg of the sync-VFS
// substrate; see docs/vfs-sync-api-plan.md § Executor).
//
// Why a worker: Executor is a PROXY_TO_PTHREAD build, so emscripten proxies
// every FS syscall to the *instantiating* thread (the "main runtime thread").
// Instantiated on the page, that thread is the browser main thread — where
// Atomics.wait is illegal, so the emscripten FS can never block on the Yore
// VFS (which is why the pc_vfs C bridge intercepts libc symbols on the pthread
// instead, and why stdio streams slipped under it — #711). Instantiated HERE,
// the main runtime thread is this worker: Atomics.wait is legal, an FS.mount
// backend can service /mac synchronously against the desktop VFS, and the
// engine's proxied work (SDL blits, FS, IDBFS syncfs) stops competing with
// the desktop for the page main thread (.claude/rules/workers.md).
//
// The engine itself is unchanged: main() still runs on a pool pthread, the
// emulator/timer/SDL threads still exist, wasm memory is still a
// SharedArrayBuffer. Everything page-side (rootless compositor, the futex
// servicers, framed input listeners, audio playback, clipboard) reads/writes
// that SAB or talks to this worker over messages.
//
// Message protocol (page ⇄ worker):
//   →  { type:"boot", rootless, args, idbfsDir, env, mounts, vfsSab, canvas?, scrapText }
//        canvas: OffscreenCanvas, TRANSFERRED (framed mode only; frameless
//        uses an internal dummy — SDL's screen blit stays worker-side).
//        vfsSab: the mac-volume servicer's standalone futex ring (SHARED) —
//        this worker's VFSFS mounts block on it, the page services it.
//   →  { type:"servicers-ready" }   page mapped the MacTCP ring; releases main()
//   →  { type:"input", ev:"mouse"|"key", ... }   framed-mode input injection
//   →  { type:"scrap", text }       Yore clipboard mirror push (guest paste reads it)
//   →  { type:"quit" }              flush + terminate threads + close
//   ←  { type:"rings", sab, tcpRing }            preRun: map the MacTCP ring
//   ←  { type:"ready", sab, table, inputRing }   factory resolved (boot done)
//   ←  { type:"sab", sab }          wasm memory grew — fresh buffer for readers
//   ←  { type:"audio", sampleRate, bufferSize, channels }   PCM out (transfer)
//   ←  { type:"scrap-put", text }   guest copied TEXT
//   ←  { type:"exit" }              guest OS exited itself (ExitToShell)
//   ←  { type:"quit-done" }         teardown finished
//   ←  { type:"err"|"log", text }

const __noop = () => {};

// Surface uncaught glue errors (async wasm init / pthread stragglers) to the
// page log instead of dying silently. The page's worker.onerror also fires,
// but without the stack.
self.addEventListener("error", (e) => {
  try {
    self.postMessage({
      type: "err",
      text:
        "UNCAUGHT: " +
        (e.message || "") +
        " @ " +
        (e.filename || "") +
        ":" +
        (e.lineno || "") +
        "\n" +
        ((e.error && e.error.stack) || ""),
    });
  } catch {}
});

// ───────────────────────── DOM stubs ─────────────────────────────────────────
// The glue's proxied canvas/event work runs on THIS thread now (it's the main
// runtime thread), and SDL2's emscripten backend reads document/window/screen
// surfaces a worker doesn't have. window MUST be the worker global itself so
// bare `document`/`screen` references and `window.x` resolve to the same
// stubs (same rationale as dosbox-worker.ts).
function makeStyle() {
  return {
    setProperty: __noop,
    removeProperty: __noop,
    getPropertyValue: () => "",
    cursor: "",
    width: "",
    height: "",
  };
}
function makeDomTarget(extra) {
  const et = new EventTarget();
  return Object.assign(
    et,
    {
      addEventListener: et.addEventListener.bind(et),
      removeEventListener: et.removeEventListener.bind(et),
      dispatchEvent: et.dispatchEvent.bind(et),
    },
    extra,
  );
}
self.window = self;
self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
self.document = makeDomTarget({
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => {
    if (String(tag).toLowerCase() === "canvas") return wrapCanvas(new OffscreenCanvas(1, 1));
    return { style: makeStyle(), addEventListener: __noop, getContext: () => null };
  },
  documentElement: { style: {} },
  body: { style: {} },
  hidden: false,
  visibilityState: "visible",
  hasFocus: () => true,
  exitPointerLock: __noop,
  exitFullscreen: __noop,
  fullscreenElement: null,
  pointerLockElement: null,
});
Object.assign(self, {
  innerWidth: 1920,
  innerHeight: 1080,
  devicePixelRatio: 1,
  matchMedia: () => ({ matches: false, addEventListener: __noop, removeEventListener: __noop }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});
if (typeof self.requestAnimationFrame !== "function") {
  self.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  self.cancelAnimationFrame = (id) => clearTimeout(id);
}

// Give an OffscreenCanvas the DOM-element surface the glue + SDL touch.
// OffscreenCanvas is already a real EventTarget with width/height and a real
// getContext, so SDL's event registration and software blit work on it as-is;
// only the element-ish props need stubbing.
function wrapCanvas(oc) {
  oc.id = oc.id || "canvas";
  oc.style = makeStyle();
  oc.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: oc.width,
    height: oc.height,
    right: oc.width,
    bottom: oc.height,
  });
  Object.defineProperty(oc, "clientWidth", { get: () => oc.width, configurable: true });
  Object.defineProperty(oc, "clientHeight", { get: () => oc.height, configurable: true });
  oc.setAttribute = __noop;
  oc.getAttribute = () => null;
  oc.focus = __noop;
  oc.blur = __noop;
  oc.parentNode = null;
  oc.ownerDocument = self.document;
  oc.requestPointerLock = __noop;
  oc.requestFullscreen = () => Promise.resolve();
  // SDL's custom-cursor path (SDL_CreateColorCursor → emscripten mouse code)
  // draws the cursor on a document.createElement("canvas") and reads it back
  // with toDataURL to build a CSS `cursor: url(...)`. OffscreenCanvas has no
  // sync toDataURL, and the style it would land on is a stub anyway (rootless
  // renders cursors from the yorebridge cursor block; framed shows the page
  // cursor) — return an empty data URL so the call is harmless instead of a
  // fatal TypeError on the runtime thread.
  oc.toDataURL = () => "data:,";
  return oc;
}

// ───────────────────────── AudioContext stub (SDL2 ScriptProcessor pull) ─────
// SDL2's emscripten audio creates its AudioContext + ScriptProcessorNode on
// the main runtime thread (MAIN_THREAD_EM_ASM) — this worker, which has no
// real AudioContext. Same recipe as scummvm-worker.ts: drive onaudioprocess
// on a wall-clock timer at the buffer cadence, transfer the filled PCM to the
// page, which schedules it gaplessly on a real AudioContext behind the shared
// master gain.
let audioDriver = null; // { stop() }
function makeFakeAudioContext() {
  const sampleRate = 44100;
  let t0 = performance.now();
  return {
    sampleRate,
    state: "running", // never take SDL's suspended/silence path
    get currentTime() {
      return (performance.now() - t0) / 1000;
    },
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize, _inCh, outCh) {
      const channels = Math.max(1, outCh | 0);
      const node = { onaudioprocess: null, connect: __noop, disconnect: __noop, bufferSize };
      const periodMs = Math.max(4, (bufferSize / sampleRate) * 1000);
      const timer = setInterval(() => {
        if (!node.onaudioprocess) return;
        const planar = [];
        for (let c = 0; c < channels; c++) planar.push(new Float32Array(bufferSize));
        const outputBuffer = {
          numberOfChannels: channels,
          length: bufferSize,
          sampleRate,
          getChannelData: (c) => planar[c],
        };
        try {
          node.onaudioprocess({ outputBuffer, playbackTime: 0 });
        } catch (e) {
          self.postMessage({
            type: "err",
            text: "audio onaudioprocess: " + ((e && e.message) || e),
          });
          return;
        }
        // Skip all-silence blocks (the Mac is quiet most of the time) so the
        // page isn't scheduling empty buffers forever.
        let silent = true;
        for (const a of planar) {
          for (let i = 0; i < a.length; i += 64)
            if (a[i] !== 0) {
              silent = false;
              break;
            }
          if (!silent) break;
        }
        if (silent) return;
        const transfer = planar.map((a) => a.buffer);
        self.postMessage({ type: "audio", sampleRate, bufferSize, channels: planar }, transfer);
      }, periodMs);
      audioDriver = { stop: () => clearInterval(timer) };
      return node;
    },
    createBuffer(ch, len, rate) {
      const planar = [];
      for (let c = 0; c < ch; c++) planar.push(new Float32Array(len));
      return {
        numberOfChannels: ch,
        length: len,
        sampleRate: rate,
        getChannelData: (c) => planar[c],
      };
    },
    createBufferSource: () => ({ connect: __noop, start: __noop, stop: __noop, buffer: null }),
    createGain: () => ({ connect: __noop, disconnect: __noop, gain: { value: 1 } }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => {
      audioDriver?.stop();
      audioDriver = null;
      return Promise.resolve();
    },
  };
}
self.AudioContext = makeFakeAudioContext;
self.webkitAudioContext = makeFakeAudioContext;

// ───────────────────────── framed-mode input injection ───────────────────────
// SDL2's emscripten backend registered its listeners on the stub canvas /
// document above (via the glue's patched findEventTarget → Module.canvas).
// MouseEvent/KeyboardEvent aren't constructable in a worker; dispatch generic
// Events carrying the fields the handlers read. (Frameless mode never comes
// through here — its input rides the yorebridge SPSC ring in shared memory,
// written directly by the page compositor.)
let canvas = null; // the live (wrapped) OffscreenCanvas
function injectMouse(d) {
  if (!canvas) return;
  const x = d.fx != null ? Math.round(d.fx * canvas.width) : d.x || 0;
  const y = d.fy != null ? Math.round(d.fy * canvas.height) : d.y || 0;
  const ev = new Event(d.kind, { bubbles: true, cancelable: true });
  Object.assign(ev, {
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    pageX: x,
    pageY: y,
    offsetX: x,
    offsetY: y,
    movementX: d.dx || 0,
    movementY: d.dy || 0,
    button: d.button || 0,
    buttons: d.buttons || 0,
    ctrlKey: !!d.ctrl,
    shiftKey: !!d.shift,
    altKey: !!d.alt,
    metaKey: !!d.meta,
    deltaY: d.deltaY || 0,
    detail: d.detail || 0,
    // NO `target:` here — Event.prototype.target is getter-only, so
    // Object.assign THROWS mid-assignment (checked empirically in Chromium),
    // losing the rest of the fields and the dispatch. dispatchEvent(canvas)
    // sets target to the canvas anyway.
    view: self.window,
    relatedTarget: null,
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  // SDL2 listens for move/down/wheel on the canvas but UP on document (drag
  // release outside the window) — and stub events can't bubble between the
  // two, so route explicitly (same split as scummvm-worker.ts).
  const target = d.kind === "mouseup" ? self.document : canvas;
  target.dispatchEvent(ev);
}
function makeKeyEvent(kind, d, charCode) {
  const ev = new Event(kind, { bubbles: true, cancelable: true });
  const mods = { Shift: !!d.shift, Control: !!d.ctrl, Alt: !!d.alt, Meta: !!d.meta };
  Object.assign(ev, {
    key: d.key,
    code: d.code,
    keyCode: charCode != null ? charCode : d.keyCode || 0,
    which: charCode != null ? charCode : d.keyCode || 0,
    charCode: charCode != null ? charCode : d.charCode || 0,
    location: d.location || 0,
    repeat: !!d.repeat,
    ctrlKey: !!d.ctrl,
    shiftKey: !!d.shift,
    altKey: !!d.alt,
    metaKey: !!d.meta,
    view: self.window,
    // NO `target:` — see injectMouse; dispatchEvent sets it.
    getModifierState: (k) => !!mods[k],
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  return ev;
}
function injectKey(d) {
  if (!canvas) return;
  // SDL2 registers keyboard on the element SDL_EMSCRIPTEN_KEYBOARD_ELEMENT
  // names — the canvas.
  canvas.dispatchEvent(makeKeyEvent(d.kind, d));
  // A real keydown of a printable char is followed by a keypress carrying the
  // (case-correct) character; SDL2's text path reads its charCode. Synthetic
  // keydowns generate none, so emit it for printable keys (dosbox/scummvm do
  // the same).
  if (
    d.kind === "keydown" &&
    typeof d.key === "string" &&
    d.key.length === 1 &&
    !d.ctrl &&
    !d.meta
  ) {
    canvas.dispatchEvent(makeKeyEvent("keypress", d, d.key.charCodeAt(0)));
  }
}

// ───────────────────────── engine lifecycle ──────────────────────────────────
let module = null;
let booted = false; // factory resolved (filters the PROXY_TO_PTHREAD stub exit)
let exited = false;
let syncTimer = null;
let sabTimer = null;
let servicersReady = null; // resolver for the rings handshake
let scrapText = ""; // Yore clipboard mirror (page pushes; guest paste reads)

function flush(m) {
  return new Promise((resolve) => m.FS.syncfs(false, () => resolve()));
}

// Write upstream's --appearance resource packs into the instance System
// Folder as AppleDouble pairs (`mac.rsrc` + `%mac.rsrc`, same for windows).
// Vendored under vendor/executor/appearance/ (`.ad` = the `%` resource-fork
// sidecar — git-friendlier than a literal `%` filename). Idempotent overwrite
// so pack refreshes land on the next boot.
async function seedAppearancePacks(FS, systemFolder) {
  const base = new URL("../../../vendor/executor/appearance/", self.location.href);
  try {
    FS.mkdirTree(systemFolder);
  } catch {
    /* already exists */
  }
  for (const name of ["mac.rsrc", "windows.rsrc"]) {
    const [dataRes, adRes] = await Promise.all([
      fetch(new URL(name, base)),
      fetch(new URL(name + ".ad", base)),
    ]);
    if (!dataRes.ok || !adRes.ok) {
      throw new Error(`appearance pack fetch failed for ${name}`);
    }
    const [data, ad] = await Promise.all([dataRes.arrayBuffer(), adRes.arrayBuffer()]);
    FS.writeFile(systemFolder + "/" + name, new Uint8Array(data));
    FS.writeFile(systemFolder + "/%" + name, new Uint8Array(ad));
  }
}

async function boot(msg) {
  scrapText = msg.scrapText || "";
  canvas = wrapCanvas(msg.canvas || new OffscreenCanvas(640, 480));

  // The sync-VFS substrate (Strategy A, docs/vfs-sync-api-plan.md): /mac and
  // /ext are REAL emscripten filesystems (VFSFS mounts) whose node_ops call a
  // futex SyncVfsClient. Every FS syscall — including the raw ones fopen /
  // boost streams compile down to — proxies to THIS thread (the main runtime
  // thread), blocks in Atomics.wait, and is answered by the page-side
  // mac-volume servicer over `msg.vfsSab`. This replaces the retired pc_vfs C
  // bridge (strong libc-symbol overrides), whose symbol-level interception is
  // exactly what stdio streams slipped under (#711).
  const [futex, vfsfs, factoryMod] = await Promise.all([
    import(new URL("../../kernel/wasi/futex.ts", self.location.href).href),
    import(new URL("../../sync-fs/emscripten-vfs-fs.ts", self.location.href).href),
    import(new URL("../../../vendor/executor/executor.mjs", self.location.href).href),
  ]);
  const factory = factoryMod.default;

  // One futex client serves every mount; a per-mount wrapper turns VFSFS's
  // mount-relative paths back into the full guest paths ("/mac/...", "/ext/...")
  // the servicer's mount router dispatches on. The wake is a plain
  // Atomics.notify on the ring's turn slot — the servicer's waitAsync drain
  // parks there (mac-volume-servicer.ts "Wake protocol").
  const vfsCtrl = new Int32Array(msg.vfsSab, 0, 9 /* HEADER_SLOTS */);
  const vfsClient = new futex.SyncVfsClient(msg.vfsSab, {
    onGo: () => Atomics.notify(vfsCtrl, futex.I_TURN),
  });
  // localStorage["yore.executor.vfsDebug"]="1" (page-read, passed in the boot
  // msg) → narrate every VFSFS client round + its result/errno ([yore-vfs]
  // lines) — the successor of the retired C bridge's PC_VFS_DEBUG, kept
  // in-tree per the instrument-before-theorizing rule.
  const rawClient = msg.vfsDebug
    ? (() => {
        const wrapped = {};
        for (const op of ["stat", "list", "read", "write", "truncate", "mkdir", "remove", "move"]) {
          wrapped[op] = (...a) => {
            try {
              const r = vfsClient[op](...a);
              console.log(
                `[yore-vfs] ${op} ${a[0]} -> ${op === "stat" ? JSON.stringify(r) : op === "list" ? (r?.length ?? 0) + " items" : op === "read" ? (r?.length ?? 0) + "b" : "ok"}`,
              );
              return r;
            } catch (e) {
              console.warn(`[yore-vfs] ${op} ${a[0]} !! ${(e && (e.code || e.errno)) ?? e}`);
              throw e;
            }
          };
        }
        return wrapped;
      })()
    : vfsClient;
  const prefixedClient = (prefix) => {
    const full = (rel) => prefix + (rel === "/" ? "" : rel);
    return {
      stat: (p) => rawClient.stat(full(p)),
      list: (p) => rawClient.list(full(p)),
      read: (p, off, len) => rawClient.read(full(p), off, len),
      // Chunk under the ring's data capacity: a single guest write() can be
      // arbitrarily large, but one futex round carries at most `capacity`
      // bytes (SyncVfsClient.write throws EMSGSIZE over it).
      write: (p, off, bytes) => {
        const cap = Math.max(1, vfsClient.capacity);
        if (bytes.length <= cap) {
          rawClient.write(full(p), off, bytes);
          return;
        }
        for (let i = 0; i < bytes.length; i += cap)
          rawClient.write(full(p), off + i, bytes.subarray(i, Math.min(i + cap, bytes.length)));
      },
      truncate: (p, size) => rawClient.truncate(full(p), size),
      mkdir: (p) => rawClient.mkdir(full(p)),
      remove: (p) => rawClient.remove(full(p)),
      move: (s, d) => rawClient.move(full(s), full(d)),
    };
  };

  const idbfsDir = msg.idbfsDir;
  const config = {
    canvas,
    arguments: msg.args,
    preRun: [
      () => {
        const m = config;
        for (const [k, v] of Object.entries(msg.env || {})) m.ENV[k] = v;

        // Persist the instance's System Folder / prefs / cnidmap in IDBFS
        // (IndexedDB is reachable from a worker). Restore must complete
        // before main() — hold the runtime on a run dependency until
        // syncfs(true) finishes. On first run the mount is empty and
        // Executor self-extracts its System Folder.
        m.FS.mkdir(idbfsDir);
        m.FS.mount(m.FS.filesystems.IDBFS, {}, idbfsDir);
        m.addRunDependency("executor-idbfs");
        m.FS.syncfs(true, (err) => {
          if (err) console.warn("[executor-worker] IDBFS restore failed:", err);
          // Seed --appearance packs (mac.rsrc / windows.rsrc). Upstream's
          // InitPaths only extracts System/Browser/Printer/godata.sav from
          // cmrc; the appearance overlays live in skel and aren't embedded.
          // Write them into the instance System Folder (AppleDouble pair)
          // before main() so ROMlib_set_appearance can open them. Vendored
          // under vendor/executor/appearance/ (see that README).
          m.addRunDependency("executor-appearance");
          m.removeRunDependency("executor-idbfs");
          const systemFolder = (msg.env && msg.env.SystemFolder) || idbfsDir + "/System Folder";
          seedAppearancePacks(m.FS, systemFolder)
            .catch((e) => console.warn("[executor-worker] appearance seed failed:", e))
            .finally(() => m.removeRunDependency("executor-appearance"));
        });

        // Mount /mac (+ the run-from-anywhere /ext) as live VFSFS views of the
        // desktop VFS. The page's servicer was created BEFORE this worker
        // spawned, so the mounts are serviceable the moment main()'s
        // MacVolumes scan touches them — no handshake needed for the FS.
        // errno: Executor's glue is emsdk 4.x, whose musl uses WASI errno
        // numbering (ENOENT=44) — translate sync-vfs's classic numbers or the
        // guest's first missing-file probe reads as EACCES and boost's
        // throwing is_regular_file overload kills the emulator pthread with
        // an uncaught filesystem_error (found via yore.executor.vfsDebug).
        for (const prefix of msg.mounts || []) {
          m.FS.mkdir(prefix);
          m.FS.mount(
            vfsfs.createVfsFs(m.FS, prefixedClient(prefix), { errno: vfsfs.wasiErrno }),
            {},
            prefix,
          );
        }

        // The MacTCP futex ring still lives at a static address inside the
        // wasm SAB (mactcp_bridge.cpp, #711). The page maps it and stands up
        // the net servicer; hold the runtime on a run dependency until it
        // acks so the guest driver's first socket call can't beat it. (Static
        // C data sits well below the initial memory size, so the boot-time
        // SAB stays valid for the ring even after memory growth.)
        m.addRunDependency("yore-servicers");
        servicersReady = () => m.removeRunDependency("yore-servicers");
        self.postMessage({
          type: "rings",
          sab: m.HEAPU8.buffer,
          tcpRing: typeof m._yore_mactcp_ring === "function" ? m._yore_mactcp_ring() : 0,
        });
      },
    ],
    print: (t) => console.log("[executor]", t),
    printErr: (t) => console.warn("[executor]", t),
    // Mac Scrap ↔ Yore clipboard bridge (#659). The SDL2 vdriver's putScrap/
    // getScrap call these via MAIN_THREAD_EM_ASM — on THIS thread now. Put
    // posts to the page (async is fine); Get must return synchronously, so it
    // reads the mirror the page pushes ({type:"scrap"}).
    pcPutScrap: (text) => {
      scrapText = text; // self-copy: keep the mirror coherent without a round-trip
      self.postMessage({ type: "scrap-put", text });
    },
    pcGetScrapText: () => scrapText,
    // Guest OS exited itself (Browser File ▸ Quit → ExitToShell). The patched
    // glue calls Module.onExit on any exit; the boot-time PROXY_TO_PTHREAD
    // stub exit fires DURING the factory call, before `booted` — filter it.
    onExit: () => {
      if (!booted || exited) return;
      exited = true;
      audioDriver?.stop();
      self.postMessage({ type: "exit" });
    },
  };

  module = await factory(config);
  booted = true;

  // Periodic pref flush (cheap: IDBFS diffs mtimes).
  syncTimer = setInterval(() => {
    if (module && !exited) void flush(module);
  }, 30_000);

  // Memory-growth watch: wasm shared memory growth mints a NEW SharedArrayBuffer
  // object (the old one stays valid for its length but can't see new pages).
  // Page-side readers (the rootless compositor's window-buffer blits) need the
  // fresh buffer; the rings/table sit at static addresses and don't care.
  let lastSab = module.HEAPU8.buffer;
  sabTimer = setInterval(() => {
    if (!module) return;
    const b = module.HEAPU8.buffer;
    if (b !== lastSab) {
      lastSab = b;
      self.postMessage({ type: "sab", sab: b });
    }
  }, 1000);

  self.postMessage({
    type: "ready",
    sab: module.HEAPU8.buffer,
    table: module._yore_rootless_table(),
    inputRing: module._yore_rootless_ring(),
  });
}

async function quit() {
  const m = module;
  module = null;
  if (syncTimer !== null) clearInterval(syncTimer);
  if (sabTimer !== null) clearInterval(sabTimer);
  audioDriver?.stop();
  if (m && !exited) {
    exited = true;
    try {
      await flush(m); // final pref persist before the threads die
    } catch (e) {
      console.warn("[executor-worker] final syncfs failed:", e);
    }
    try {
      m.SDL2?.audioContext?.close();
    } catch {}
    try {
      m.PThread?.terminateAllThreads?.();
    } catch (e) {
      console.warn("[executor-worker] terminateAllThreads:", e);
    }
  }
  self.postMessage({ type: "quit-done" });
  // Give the terminate a beat to settle, then die (kills any straggler
  // pthread workers with us).
  setTimeout(() => self.close(), 250);
}

self.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case "boot":
      boot(msg).catch((err) => {
        console.warn("[executor-worker] boot failed:", err);
        self.postMessage({ type: "err", text: "boot failed: " + ((err && err.stack) || err) });
      });
      break;
    case "servicers-ready":
      servicersReady?.();
      servicersReady = null;
      break;
    case "input":
      if (msg.ev === "mouse") injectMouse(msg);
      else if (msg.ev === "key") injectKey(msg);
      break;
    case "scrap":
      scrapText = msg.text || "";
      break;
    case "quit":
      void quit();
      break;
  }
};
