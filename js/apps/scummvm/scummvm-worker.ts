/* eslint-disable */
// @ts-nocheck — classic worker with intentional fake-DOM/Audio globals
// (self.window, self.document, self.AudioContext) + importScripts of the
// MODULARIZE glue; checkJs can't model these.
// scummvm-worker.js — runs the stock single-threaded ASYNCIFY ScummVM build
// OFF the browser main thread, inside this dedicated Web Worker (issue #280).
//
// Why a worker and not PROXY_TO_PTHREAD: ScummVM's emscripten port is built for
// cooperative single-threading (ASYNCIFY yields between frames; audio/timer are
// browser callbacks, not OS threads). PROXY_TO_PTHREAD promotes those to real
// pthreads, which deadlock on mutexes the port treats as no-ops. Running the
// stock single-threaded build inside ONE worker keeps it single-threaded (no
// real threads → no deadlock) while still moving it off the main thread.
//
// This is a CLASSIC worker (it importScripts() the MODULARIZE glue). It owns no
// DOM — the host (js/apps/scummvm/engine.ts) transfers an OffscreenCanvas for
// rendering, forwards input as messages we inject into SDL, and plays the PCM
// we ship out (a worker has no AudioContext). The bespoke pieces below stand in
// for the DOM/Audio APIs SDL's emscripten glue expects.
//
// Message protocol (host ⇄ worker):
//   →  { type:"boot", canvas, base, args, games, dataFiles, userFiles }
//   →  { type:"input", ev:"mouse"|"key", ... }
//   →  { type:"flush" }   request an IDBFS save sync (acked with "flushed")
//   →  { type:"quit" }    final flush + acks "quit-done"
//   ←  { type:"ready" | "log" | "err" | "audio" | "title" | "flushed" | "quit-done" }

// ───────────────────────── DOM stubs (no document/window/screen in a worker) ──
// SDL's emscripten event code registers listeners on document/window and reads
// screen/window sizes. We give it real EventTargets (so registration attaches
// and our injected input dispatches reach SDL's handlers) plus the few props it
// reads. The codemod (vendor/scummvm build) already fakes the wasm-side
// screen-size reads; these cover the JS-side glue.
const __noop = () => {};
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
self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
self.document = makeDomTarget({
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, addEventListener: __noop, getContext: () => null }),
  documentElement: { style: {} },
  body: { style: {} },
  hidden: false,
  visibilityState: "visible",
  hasFocus: () => true,
  cookie: "",
  exitPointerLock: __noop,
  exitFullscreen: __noop,
  fullscreenElement: null,
  pointerLockElement: null,
});
self.window = makeDomTarget({
  innerWidth: 1920,
  innerHeight: 1080,
  devicePixelRatio: 1,
  screen: self.screen,
  document: self.document,
  location: { href: "", hash: "", search: "" },
  requestAnimationFrame: (cb) => setTimeout(() => cb(performance.now()), 16),
  cancelAnimationFrame: __noop,
  matchMedia: () => ({ matches: false, addEventListener: __noop, removeEventListener: __noop }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

// ───────────────────────── AudioContext polyfill (ship PCM to the host) ───────
// SDL's emscripten audio does `new AudioContext()` + createScriptProcessor +
// onaudioprocess; a worker has no AudioContext. We polyfill just that surface:
// our ScriptProcessor's onaudioprocess is driven on a wall-clock timer at the
// buffer cadence, SDL fills our channel arrays (via its feedAudio EM_ASM
// writing into outputBuffer.getChannelData(c)), and we transfer the PCM to the
// host, which schedules it on a REAL AudioContext. Single-threaded JS in the
// worker means onaudioprocess only fires between ASYNCIFY yields — same model
// as the stock main-thread ScriptProcessor, so no reentrancy hazard.
const AUDIO_SAMPLE_RATE = 44100;
let audioDriver = null; // { stop() }
function makeFakeAudioContext() {
  const sampleRate = AUDIO_SAMPLE_RATE;
  return {
    sampleRate,
    state: "running", // pretend running so SDL skips its suspended/silence path
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize, _inCh, outCh) {
      const channels = Math.max(1, outCh | 0);
      const node = { onaudioprocess: null, connect: __noop, disconnect: __noop, bufferSize };
      // Drive onaudioprocess at the buffer cadence; ship the filled PCM out.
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
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
self.AudioContext = makeFakeAudioContext;
self.webkitAudioContext = makeFakeAudioContext;

// ───────────────────────── input injection ───────────────────────────────────
// MouseEvent/KeyboardEvent are not constructable in a worker (Window-only), so
// we dispatch generic Events carrying the fields emscripten's handlers read.
let offscreen = null;
function injectMouse(d) {
  // Coords arrive as fractions [0..1] of the display; map to the canvas
  // backing-store size SDL renders into (its getBoundingClientRect stub reports
  // that size, so backing pixels = the coords SDL expects).
  const x = d.fx != null && offscreen ? Math.round(d.fx * offscreen.width) : d.x || 0;
  const y = d.fy != null && offscreen ? Math.round(d.fy * offscreen.height) : d.y || 0;
  const ev = new Event(d.kind, { bubbles: true, cancelable: true });
  Object.assign(ev, {
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    pageX: x,
    pageY: y,
    movementX: d.dx || 0,
    movementY: d.dy || 0,
    button: d.button || 0,
    buttons: d.buttons || 0,
    ctrlKey: !!d.ctrl,
    shiftKey: !!d.shift,
    altKey: !!d.alt,
    metaKey: !!d.meta,
    detail: 1,
    view: self.window,
    relatedTarget: null,
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  // SDL listens for move/down/wheel on the canvas, up on document.
  const target = d.kind === "mouseup" ? self.document : offscreen;
  target && target.dispatchEvent(ev);
}
function injectKey(d) {
  const ev = new Event(d.kind, { bubbles: true, cancelable: true });
  Object.assign(ev, {
    key: d.key,
    code: d.code,
    keyCode: d.keyCode || 0,
    which: d.keyCode || 0,
    charCode: d.charCode || 0,
    location: d.location || 0,
    repeat: !!d.repeat,
    ctrlKey: !!d.ctrl,
    shiftKey: !!d.shift,
    altKey: !!d.alt,
    metaKey: !!d.meta,
    view: self.window,
    preventDefault: __noop,
    stopPropagation: __noop,
    getModifierState: () => false,
  });
  // SDL registers keyboard on window.
  self.window.dispatchEvent(ev);
}

// ───────────────────────── boot ───────────────────────────────────────────────
let Module = null;
let syncing = false;

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("fetch " + url + " (" + r.status + ")");
  return new Uint8Array(await r.arrayBuffer());
}

function syncSaves(done) {
  if (!Module || syncing) {
    done && done();
    return;
  }
  syncing = true;
  try {
    Module.FS.syncfs(false, () => {
      syncing = false;
      done && done();
    });
  } catch {
    syncing = false;
    done && done();
  }
}

async function boot(msg) {
  const { base, args, games, dataFiles } = msg;
  // Live VFSFS mount for /vfs (#660): a classic worker can't static-import, so
  // dynamic-import the sync-VFS client and build it over the shared SAB. The
  // client blocks THIS worker on Atomics.wait while the host services the async
  // VFS — no bulk copy of the game folder.
  const here = self.location.href;
  const [{ SyncVfsClient }, { createVfsFs }] = await Promise.all([
    import(new URL("../../kernel/wasi/futex.ts", here).href),
    import(new URL("../../sync-fs/emscripten-vfs-fs.ts", here).href),
  ]);
  const client = new SyncVfsClient(msg.sab, { onGo: () => self.postMessage({ type: "go" }) });
  offscreen = msg.canvas;
  // SDL looks the canvas up by id ("#canvas"); an OffscreenCanvas has no id and
  // no getBoundingClientRect/style. Stub them so the codemod's
  // findEventTarget→Module.canvas + SDL's size probe round-trip.
  offscreen.id = "canvas";
  if (!offscreen.style) offscreen.style = {};
  offscreen.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: offscreen.width,
    height: offscreen.height,
    right: offscreen.width,
    bottom: offscreen.height,
  });
  Object.defineProperty(offscreen, "clientWidth", {
    get: () => offscreen.width,
    configurable: true,
  });
  Object.defineProperty(offscreen, "clientHeight", {
    get: () => offscreen.height,
    configurable: true,
  });

  // Fetch bundled game + /data support bytes up front so preRun writes them
  // synchronously into MEMFS.
  const gameBytes = new Map();
  for (const g of games) {
    for (const f of g.files)
      gameBytes.set(
        g.id + "/" + f,
        await fetchBytes(base + "vendor/scummvm/games/" + g.id + "/" + f),
      );
  }
  const dataBytes = [];
  for (const name of dataFiles)
    dataBytes.push(await fetchBytes(base + "vendor/scummvm/data/" + name));

  importScripts(base + "vendor/scummvm/scummvm.js"); // defines createScummVMModule

  Module = {
    canvas: offscreen,
    arguments: args,
    locateFile: (path) => (path === "scummvm.wasm" ? base + "vendor/scummvm/scummvm.wasm" : path),
    preRun: () => {
      const FS = Module.FS;
      FS.mkdir("/games");
      for (const g of games) {
        FS.mkdir("/games/" + g.id);
        for (const f of g.files)
          FS.createDataFile("/games/" + g.id, f, gameBytes.get(g.id + "/" + f), true, false);
      }
      FS.mkdir("/data");
      dataFiles.forEach((name, i) => FS.createDataFile("/data", name, dataBytes[i], true, false));
      // User games: mount /vfs as a LIVE view of /Home/Games (#660). The host
      // services reads over the SAB, so game data is read on demand instead of
      // bulk-copied into MEMFS at boot.
      FS.mkdir("/vfs");
      FS.mount(createVfsFs(FS, client), {}, "/vfs");
      // Persistent saves + config: IDBFS at /saves, restored before main runs.
      FS.mkdir("/saves");
      FS.mount(FS.filesystems.IDBFS, {}, "/saves");
      Module.addRunDependency("scummvm-idbfs");
      FS.syncfs(true, () => {
        if (!FS.analyzePath("/saves/scummvm.ini").exists) {
          FS.writeFile("/saves/scummvm.ini", msg.defaultIni || "[scummvm]\n");
        } else {
          // Heal a persisted fullscreen=true (no gesture at boot → broken).
          const ini = FS.readFile("/saves/scummvm.ini", { encoding: "utf8" });
          const cleaned = ini.replace(/^fullscreen=true\n?/gm, "");
          if (cleaned !== ini) FS.writeFile("/saves/scummvm.ini", cleaned);
        }
        Module.removeRunDependency("scummvm-idbfs");
      });
    },
    print: (t) => self.postMessage({ type: "log", text: t }),
    printErr: (t) => self.postMessage({ type: "err", text: t }),
    setStatus: __noop,
    monitorRunDependencies: __noop,
    quit: (_status, toThrow) => {
      self.postMessage({ type: "exit" });
      throw toThrow;
    },
  };

  await createScummVMModule(Module);
  // Periodic save flush.
  setInterval(() => syncSaves(null), 15000);
  self.postMessage({ type: "ready" });
}

self.onmessage = async (e) => {
  const m = e.data;
  switch (m.type) {
    case "boot":
      try {
        await boot(m);
      } catch (err) {
        self.postMessage({ type: "err", text: "BOOT FAILED: " + ((err && err.message) || err) });
      }
      break;
    case "input":
      try {
        m.ev === "key" ? injectKey(m) : injectMouse(m);
      } catch {}
      break;
    case "flush":
      syncSaves(() => self.postMessage({ type: "flushed" }));
      break;
    case "quit":
      try {
        audioDriver && audioDriver.stop();
      } catch {}
      syncSaves(() => self.postMessage({ type: "quit-done" }));
      break;
  }
};
