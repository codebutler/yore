/* eslint-disable */
// @ts-nocheck — classic worker: fake DOM + importScripts of Emscripten glue.
// boxed-worker.ts — runs vendored BoxedWine (vendor/boxedwine/) OFF the main
// thread. Phase 0: framed single OffscreenCanvas (SkiFree / Wine6 FS).
//
// Protocol:
//   → { type:"boot", canvas, vendorBase, rootZip, rootZipBytes?, appZip?, program?, … }
//   → { type:"input", ev:"mouse"|"key", … }  (SDL inject — see ScummVM/Executor)
//   → { type:"debug-read-file", id, path } (diagnostic trace retrieval)
//   → { type:"quit" }
//   ← { type:"status"|"ready"|"log"|"fatal"|"exited"|"go"|"heartbeat" }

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

/** Real OffscreenCanvas wrapped so SDL/Emscripten can treat it like HTMLCanvasElement. */
function wrapCanvas(offscreen, id) {
  if (!offscreen.style) offscreen.style = {};
  if (offscreen.tabIndex === undefined) offscreen.tabIndex = -1;
  if (!offscreen.id) offscreen.id = id || "canvas";
  if (!offscreen.addEventListener) {
    const et = new EventTarget();
    offscreen.addEventListener = et.addEventListener.bind(et);
    offscreen.removeEventListener = et.removeEventListener.bind(et);
    offscreen.dispatchEvent = et.dispatchEvent.bind(et);
  }
  if (!offscreen.getBoundingClientRect) {
    offscreen.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      x: 0,
      y: 0,
      width: offscreen.width || 800,
      height: offscreen.height || 600,
      right: offscreen.width || 800,
      bottom: offscreen.height || 600,
      toJSON: () => ({}),
    });
  }
  if (!offscreen.focus) offscreen.focus = __noop;
  if (!offscreen.blur) offscreen.blur = __noop;
  if (!offscreen.toDataURL) {
    // Cursor path in SDL glue calls toDataURL; OffscreenCanvas lacks it.
    offscreen.toDataURL = () => "";
  }
  if (!offscreen.parentNode) {
    offscreen.parentNode = {
      appendChild: __noop,
      removeChild: __noop,
      insertBefore: __noop,
      replaceChild: __noop,
    };
  }
  return offscreen;
}

function fakeEl(id, extra) {
  return Object.assign(
    makeDomTarget({
      id,
      style: {},
      classList: { add: __noop, remove: __noop, contains: () => false },
      value: "",
      innerHTML: "",
      textContent: "",
      hidden: false,
      checked: false,
      disabled: false,
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      offsetWidth: 800,
      offsetHeight: 800,
      getContext: () => null,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      }),
      click: __noop,
      focus: __noop,
      blur: __noop,
      appendChild: __noop,
      removeChild: __noop,
      insertBefore: __noop,
      setAttribute: __noop,
      getAttribute: () => null,
      remove: __noop,
      parentNode: null,
    }),
    extra || {},
  );
}

const elements = {
  status: fakeEl("status"),
  progress: fakeEl("progress", { value: 0, max: 100 }),
  spinner: fakeEl("spinner"),
  dropzone: fakeEl("dropzone"),
  output: fakeEl("output"),
  canvas: fakeEl("canvas"),
  startbtn: fakeEl("startbtn"),
  soundToggle: fakeEl("soundToggle"),
  "sound-checkbox": fakeEl("sound-checkbox"),
  uploadbtn: fakeEl("uploadbtn"),
  downloadbtn: fakeEl("downloadbtn"),
  showConsole: fakeEl("showConsole", { checked: false }),
  pointerLock: fakeEl("pointerLock", { checked: false }),
  resize: fakeEl("resize", { checked: false }),
  tree: fakeEl("tree"),
  items: fakeEl("items"),
  message: fakeEl("message"),
  selectedItem: fakeEl("selectedItem"),
  modalLink: fakeEl("modalLink"),
  modalLinkExe: fakeEl("modalLinkExe"),
  openModalExeClick: fakeEl("openModalExeClick"),
  loadStatus: fakeEl("loadStatus"),
};

self.screen = {
  width: 1920,
  height: 1080,
  availWidth: 1920,
  availHeight: 1080,
};

function queryOne(sel) {
  if (!sel) return null;
  const s = String(sel);
  if (s === "#canvas" || s === "canvas") return elements.canvas;
  if (s.startsWith("#")) return elements[s.slice(1)] || null;
  return null;
}

self.document = makeDomTarget({
  getElementById: (id) => elements[id] || fakeEl(id),
  querySelector: queryOne,
  querySelectorAll: (sel) => {
    const el = queryOne(sel);
    return el ? [el] : [];
  },
  createElement: (tag) => {
    const t = String(tag).toLowerCase();
    if (t === "canvas") {
      // SDL cursor + Browser image decode create scratch canvases.
      return wrapCanvas(new OffscreenCanvas(8, 8), "scratch");
    }
    if (t === "img" || t === "image") {
      // Workers have no Image(); return a stub that never loads.
      return fakeEl("img", { src: "", onload: null, onerror: null, complete: false });
    }
    if (t === "audio") {
      return fakeEl("audio", {
        src: "",
        play: () => Promise.resolve(),
        pause: __noop,
        load: __noop,
      });
    }
    return fakeEl(t);
  },
  createElementNS: (_ns, tag) => self.document.createElement(tag),
  documentElement: { style: {} },
  body: fakeEl("body", {
    style: {},
    appendChild: __noop,
    removeChild: __noop,
    insertBefore: __noop,
  }),
  head: fakeEl("head"),
  hidden: false,
  visibilityState: "visible",
  hasFocus: () => true,
  cookie: "",
  title: "boxedwine",
  exitPointerLock: __noop,
  exitFullscreen: __noop,
  fullscreenElement: null,
  pointerLockElement: null,
});

// rAF: Dedicated-worker requestAnimationFrame is unreliable with a transferred
// OffscreenCanvas in Chromium (main loop arms one frame then never reticks —
// Symptom: "Showing Window" then a stuck Wine-desktop blue). Always drive SDL's
// MainLoop with setTimeout so the ST emulator keeps running.
const _rafTimers = new Map();
let _rafSeq = 1;
self.requestAnimationFrame = (cb) => {
  const id = _rafSeq++;
  _rafTimers.set(
    id,
    setTimeout(() => {
      _rafTimers.delete(id);
      try {
        cb(performance.now());
      } catch (e) {
        console.error("[boxedwine] rAF callback error", e);
      }
    }, 16),
  );
  return id;
};
self.cancelAnimationFrame = (id) => {
  const t = _rafTimers.get(id);
  if (t != null) clearTimeout(t);
  _rafTimers.delete(id);
};

self.window = makeDomTarget({
  innerWidth: 800,
  innerHeight: 600,
  devicePixelRatio: 1,
  screen: self.screen,
  document: self.document,
  location: { href: "http://boxedwine.local/", hash: "", search: "", pathname: "/" },
  requestAnimationFrame: self.requestAnimationFrame.bind(self),
  cancelAnimationFrame: self.cancelAnimationFrame.bind(self),
  matchMedia: () => ({
    matches: false,
    addEventListener: __noop,
    removeEventListener: __noop,
    addListener: __noop,
    removeListener: __noop,
  }),
  getComputedStyle: () =>
    new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === "getPropertyValue") return () => "";
          return "";
        },
      },
    ),
  alert: __noop,
  onerror: null,
  setTimeout: self.setTimeout.bind(self),
  clearTimeout: self.clearTimeout.bind(self),
  setInterval: self.setInterval.bind(self),
  clearInterval: self.clearInterval.bind(self),
  performance: self.performance,
});
// Emscripten / shell often read these as globals.
self.alert = __noop;
// specialHTMLTargets captures globalThis.window/document at glue load time.
self.Window = self.Window || function Window() {};

// SDL_Init still probes AudioContext even with -nosound. Mirror ScummVM's
// Worker polyfill so init doesn't abort before video comes up.
const AUDIO_SAMPLE_RATE = 44100;
self.AudioContext = self.webkitAudioContext = function FakeAudioContext() {
  return {
    sampleRate: AUDIO_SAMPLE_RATE,
    state: "running",
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize, _inCh, outCh) {
      const channels = Math.max(1, outCh | 0);
      const node = {
        onaudioprocess: null,
        connect: __noop,
        disconnect: __noop,
        bufferSize,
      };
      // Don't spin a real timer under -nosound — a hot setInterval starves the
      // wasm main loop in the SingleThreaded build. SDL still gets a node.
      node.disconnect = __noop;
      return node;
    },
    createGain: () => ({
      connect: __noop,
      disconnect: __noop,
      gain: { value: 1 },
    }),
    createBufferSource: () => ({
      connect: __noop,
      disconnect: __noop,
      start: __noop,
      stop: __noop,
      buffer: null,
    }),
    createBuffer: (ch, len, rate) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: rate,
      getChannelData: () => new Float32Array(len),
    }),
    decodeAudioData: (buf, ok, fail) => {
      try {
        ok && ok(buf);
      } catch (e) {
        fail && fail(e);
      }
    },
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
};

// ─── input injection (main thread forwards DOM → here → SDL) ────────────────
// MouseEvent/KeyboardEvent aren't constructable in a Worker. Dispatch generic
// Events carrying the fields Emscripten's JSEvents/SDL handlers read.
let liveCanvas = null;

function injectMouse(d) {
  if (!liveCanvas) return;
  const x = d.fx != null ? Math.round(d.fx * (liveCanvas.width || 800)) : d.x || 0;
  const y = d.fy != null ? Math.round(d.fy * (liveCanvas.height || 600)) : d.y || 0;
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
    detail: 1,
    // NO `target:` — getter-only; assign throws and drops the rest of the fields.
    view: self.window,
    relatedTarget: null,
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  // SDL2: move/down/wheel on canvas; mouseup on document (stub events don't bubble).
  const target = d.kind === "mouseup" ? self.document : liveCanvas;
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
    getModifierState: (k) => !!mods[k],
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  return ev;
}

function injectKey(d) {
  // SDL2 registers keyboard on EMSCRIPTEN_EVENT_TARGET_WINDOW (= self.window
  // in our stub; captured into specialHTMLTargets at glue load).
  self.window.dispatchEvent(makeKeyEvent(d.kind, d));
  if (
    d.kind === "keydown" &&
    typeof d.key === "string" &&
    d.key.length === 1 &&
    !d.ctrl &&
    !d.meta
  ) {
    self.window.dispatchEvent(makeKeyEvent("keypress", d, d.key.charCodeAt(0)));
  }
}

self.onmessage = (ev) => {
  const msg = ev.data || {};
  if (msg.type === "boot") {
    boot(msg).catch((err) => {
      self.postMessage({
        type: "fatal",
        message: (err && err.message) || String(err),
      });
    });
  } else if (msg.type === "input") {
    if (msg.ev === "mouse") injectMouse(msg);
    else if (msg.ev === "key") injectKey(msg);
  } else if (msg.type === "debug-read-file") {
    try {
      const bytes = FS.readFile(String(msg.path || ""));
      const copy = bytes.slice();
      self.postMessage({ type: "debug-file", id: msg.id, path: msg.path, bytes: copy.buffer }, [
        copy.buffer,
      ]);
    } catch (err) {
      self.postMessage({
        type: "debug-file",
        id: msg.id,
        path: msg.path,
        error: (err && err.message) || String(err),
      });
    }
  } else if (msg.type === "profile-control") {
    try {
      if (msg.action === "start") Module._yore_profile_start();
      else if (msg.action === "stop") Module._yore_profile_stop();
      else throw new Error("unknown profile action");
      self.postMessage({ type: "profile-state", id: msg.id, action: msg.action });
    } catch (err) {
      self.postMessage({
        type: "profile-state",
        id: msg.id,
        action: msg.action,
        error: (err && err.message) || String(err),
      });
    }
  } else if (msg.type === "quit") {
    try {
      if (typeof Module !== "undefined" && Module._exit) Module._exit(0);
    } catch (_) {}
    self.postMessage({ type: "exited", code: 0 });
    self.close();
  }
};

async function boot(msg) {
  const canvas = msg.canvas;
  if (!canvas) throw new Error("boot: missing OffscreenCanvas");

  wrapCanvas(canvas, "canvas");
  liveCanvas = canvas;
  // Point fake getElementById("canvas") / querySelector("#canvas") at the
  // real OffscreenCanvas — Emscripten's JSEvents looks up "#canvas" by selector.
  elements.canvas = canvas;

  // Don't reveal the host window until the guest SDL surface / first yorewm
  // write. Never kill the launch on a blind timer — keep strace heartbeats
  // until ready or the user closes the window (#870).
  let readySent = false;
  let failed = false;
  let showingWindow = false;
  let launchStartedAt = Date.now();
  let launchProg = String(msg.program || "").trim() || "program";
  let launchTick = null;
  let lastWineLine = "";
  const traceWallStart = Number(msg.traceWallStart) || Date.now();
  const activeProcesses = new Map();
  let lastProcessEvent = "";
  let lastSlowSyscall = "";
  let lastCpuSample = "";
  let lastSyscallSummary = "";
  let jitBatching = null;

  const emitStrace = (side, op, args, result, dt) => {
    self.postMessage({
      type: "strace",
      side: side || "worker",
      op: String(op || ""),
      args: args != null ? String(args) : "",
      result: result != null ? String(result) : undefined,
      dt: dt != null ? Number(dt) : undefined,
      elapsedMs: Math.max(0, Date.now() - traceWallStart),
      tWorker: Date.now(),
    });
  };

  // A launch can take minutes on some machines. Record enough state on every
  // heartbeat to distinguish slow guest execution, cold JIT compilation,
  // cache misses, memory pressure, and a worker event loop that did not get a
  // turn. This is deliberately always-on in the bounded strace ring: the slow
  // machine is usually not the developer machine, so opt-in-after-repro loses
  // the evidence we need (#859).
  let lastLaunchSampleAt = Date.now();
  let lastFreshCompiled = 0;
  let lastCacheHits = 0;
  let lastCacheMisses = 0;
  let lastCompiledBlocks = 0;
  let lastBrowserModules = 0;
  const launchTelemetry = (elapsedSec) => {
    const now = Date.now();
    const stats = self.Module && self.Module.wasmJitStats;
    const fresh = Number(stats && stats.freshCompiled) || 0;
    const hits = Number(stats && stats.hits) || 0;
    const misses = Number(stats && stats.misses) || 0;
    const cache = self.Module && self.Module.wasmJitCache;
    const installed = self.Module && self.Module.wasmJitInstalledCache;
    const groups = self.Module && self.Module.wasmJitRuntimeGroups;
    // HEAPU8 is exported onto the classic worker global by Emscripten. Older
    // builds did not also attach it to Module, which made this report 0 MiB.
    const heap = self.HEAPU8 || (self.Module && self.Module.HEAPU8);
    const sampleMs = now - lastLaunchSampleAt;
    const batching = (self.Module && self.Module.yoreJitBatching) || jitBatching;
    const compiledBlocks = Number(batching && batching.compiledBlocks) || 0;
    const browserModules = Number(batching && batching.browserModules) || 0;
    const processList = [...activeProcesses.values()].slice(-12);
    const args = [
      "elapsed=" + elapsedSec + "s",
      "sample=" + sampleMs + "ms",
      "jitModules=" + fresh + "(+" + (fresh - lastFreshCompiled) + ")",
      "jitBlocks=" + compiledBlocks + "(+" + (compiledBlocks - lastCompiledBlocks) + ")",
      "browserModules=" + browserModules + "(+" + (browserModules - lastBrowserModules) + ")",
      "cacheHit=" + hits + "(+" + (hits - lastCacheHits) + ")",
      "cacheMiss=" + misses + "(+" + (misses - lastCacheMisses) + ")",
      "cacheEntries=" + (cache && typeof cache.size === "number" ? cache.size : 0),
      "persistInstalled=" + (installed && typeof installed.size === "number" ? installed.size : 0),
      "groups=" + (groups && typeof groups.size === "number" ? groups.size : 0),
      "heapMiB=" + (heap && heap.buffer ? Math.round(heap.buffer.byteLength / 1048576) : 0),
      "activeProc=" + JSON.stringify(processList),
      "lastProc=" + JSON.stringify(lastProcessEvent.slice(0, 120)),
      "lastSlowSyscall=" + JSON.stringify(lastSlowSyscall.slice(0, 160)),
      "lastCpu=" + JSON.stringify(lastCpuSample.slice(0, 160)),
      "lastSyscalls=" + JSON.stringify(lastSyscallSummary.slice(0, 160)),
      "lastWine=" + JSON.stringify(lastWineLine.slice(0, 80)),
    ].join(" ");
    emitStrace("worker", "launch_sample", args, "waiting");
    lastLaunchSampleAt = now;
    lastFreshCompiled = fresh;
    lastCacheHits = hits;
    lastCacheMisses = misses;
    lastCompiledBlocks = compiledBlocks;
    lastBrowserModules = browserModules;
  };

  const clearLaunchTick = () => {
    if (launchTick != null) {
      self.clearInterval(launchTick);
      launchTick = null;
    }
  };

  const sendReady = (why) => {
    if (readySent || failed) return;
    readySent = true;
    clearLaunchTick();
    emitStrace("worker", "ready", "why=" + (why || "show"), "ok");
    self.postMessage({ type: "status", message: "Ready" });
    self.postMessage({ type: "ready", why: why || "show" });
  };

  const sendFail = (message) => {
    if (readySent || failed) return;
    failed = true;
    clearLaunchTick();
    emitStrace("worker", "fatal", "", String(message || "fatal"));
    self.postMessage({ type: "status", message: message });
    self.postMessage({ type: "fatal", message });
  };

  // strace heartbeat while waiting for first display / yorewm — never sendFail.
  const startLaunchTick = () => {
    launchStartedAt = Date.now();
    lastLaunchSampleAt = launchStartedAt;
    const stats = self.Module && self.Module.wasmJitStats;
    lastFreshCompiled = Number(stats && stats.freshCompiled) || 0;
    lastCacheHits = Number(stats && stats.hits) || 0;
    lastCacheMisses = Number(stats && stats.misses) || 0;
    const batching = (self.Module && self.Module.yoreJitBatching) || jitBatching;
    lastCompiledBlocks = Number(batching && batching.compiledBlocks) || 0;
    lastBrowserModules = Number(batching && batching.browserModules) || 0;
    clearLaunchTick();
    launchTick = self.setInterval(() => {
      if (readySent || failed || showingWindow) return;
      const sec = Math.round((Date.now() - launchStartedAt) / 1000);
      launchTelemetry(sec);
      const detail = lastWineLine ? " last_wine=" + JSON.stringify(lastWineLine.slice(0, 80)) : "";
      emitStrace("worker", "wait", "first_yorewm elapsed=" + sec + "s" + detail, "…");
      self.postMessage({
        type: "status",
        message:
          "Wine 11 session (x86 interpreter)… " +
          sec +
          "s — not " +
          launchProg +
          " yet (wineboot/services first)",
      });
    }, 5000);
  };

  self.BoxedWineBoot = {
    canvas,
    vendorBase: msg.vendorBase,
    rootZip: msg.rootZip || "boxedwine.zip",
    rootZipBytes: msg.rootZipBytes || null,
    appZip: msg.appZip || "",
    appZipBytes: msg.appZipBytes || null,
    program: msg.program || "",
    programArgs: msg.programArgs || "",
    resolution: msg.resolution || "800x600",
    sound: !!msg.sound,
    wineDebug: msg.wineDebug,
    wineDebugFile: msg.wineDebugFile,
    onStatus: (m) => self.postMessage({ type: "status", message: m }),
    onStrace: (op, args, result, dt) => emitStrace("worker", op, args, result, dt),
    onLog: (m) => {
      const t = String(m || "");
      self.postMessage({ type: "log", message: t });
      let match = /^\[YORE PROC\] (?:start|exec) pid=(\d+) ppid=(\d+) exe=(.*)$/.exec(t);
      if (match) {
        const pid = Number(match[1]);
        const exe = match[3].trim();
        activeProcesses.delete(pid);
        activeProcesses.set(pid, exe + "#" + pid);
        lastProcessEvent = t;
      } else {
        match = /^\[YORE PROC\] exit pid=(\d+) code=(\d+)$/.exec(t);
        if (match) {
          activeProcesses.delete(Number(match[1]));
          lastProcessEvent = t;
        } else if (/^\[YORE SYSCALL\] slow\b/.test(t)) {
          lastSlowSyscall = t;
        } else if (/^\[YORE CPU\] /.test(t)) {
          lastCpuSample = t;
        } else if (/^\[YORE SYSCALLS\] /.test(t)) {
          lastSyscallSummary = t;
        }
      }
      match =
        /^\[WASM JIT batching\] compiledBlocks=(\d+) browserModules=(\d+).*? mapped=(\d+) anonymous=(\d+) rawBytes=(\d+) mergedBytes=(\d+)/.exec(
          t,
        );
      if (match) {
        jitBatching = {
          compiledBlocks: Number(match[1]),
          browserModules: Number(match[2]),
          mapped: Number(match[3]),
          anonymous: Number(match[4]),
          rawBytes: Number(match[5]),
          mergedBytes: Number(match[6]),
        };
      }
      let status = "";
      if (/^Loaded .+ in \d+ ms/i.test(t) || /^Mounted .+ in \d+ ms/i.test(t)) {
        status = t.trim();
      } else if (/^Starting \.\.\./i.test(t)) {
        status = "Starting…";
      } else if (/^Launching\b/i.test(t)) {
        launchProg = String(msg.program || "").trim() || "program";
        status = "Launching " + launchProg + "…";
        startLaunchTick();
      } else if (/wineboot\.exe/i.test(t)) {
        status = "Wine session: wineboot…";
      } else if (/services\.exe/i.test(t)) {
        status = "Wine session: services…";
      } else if (/winedevice\.exe/i.test(t)) {
        status = "Wine session: winedevice…";
      } else if (/mirc\.exe/i.test(t) && /Loaded|files/i.test(t)) {
        status = "Loading mirc.exe…";
      } else if (/Showing Window/i.test(t)) {
        showingWindow = true;
        clearLaunchTick();
        emitStrace("worker", "showing_window", "", "ok");
        self.setTimeout(() => sendReady("showing-window"), 3000);
        return;
      }
      if (status) self.postMessage({ type: "status", message: status });
    },
  };

  // yore-net / yore-wm / yore-audio js-libraries read these off Module before any
  // guest syscall. SABs are optional only if the main driver omitted them.
  self.Module = self.Module || {};
  function applyYoreHooks(mod) {
    if (!mod) return;
    mod.bwStrace = (op, args, result, dt) => emitStrace("worker", op, args, result, dt);
    if (msg.netSab) {
      mod.bwNetSab = msg.netSab;
      mod.bwNetReadySab = msg.netReadySab;
      mod.bwNetOnGo = () => self.postMessage({ type: "go", drive: "net", t: Date.now() });
      mod.bwNetHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwNetDebug) mod.bwNetDebug = true;
    }
    if (msg.wmSab) {
      mod.bwWmSab = msg.wmSab;
      mod.bwWmOnGo = () => {
        if (!showingWindow) {
          showingWindow = true;
          clearLaunchTick();
          emitStrace("worker", "yorewm_first", "go", "ok");
          self.setTimeout(() => sendReady("yorewm-write"), 1500);
        }
        self.postMessage({ type: "go", drive: "wm", t: Date.now() });
      };
      // POS/TITLE for published hwnds: copy to main without Atomics.wait.
      // Guest write() returns like a local USER call; host applies when it can.
      mod.bwWmPushWrite = (bytes: Uint8Array | ArrayBuffer) => {
        const buf =
          bytes instanceof ArrayBuffer
            ? bytes
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        self.postMessage({ type: "yorewm-async", bytes: buf }, [buf]);
      };
      mod.bwWmHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwWmDebug) mod.bwWmDebug = true;
    }
    if (msg.audioSab) {
      mod.bwAudioSab = msg.audioSab;
      mod.bwAudioOnGo = () => self.postMessage({ type: "go", drive: "audio", t: Date.now() });
      mod.bwAudioHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwAudioDebug) mod.bwAudioDebug = true;
    }
    if (msg.hostSab) {
      mod.bwHostSab = msg.hostSab;
      mod.bwHostOnGo = () => self.postMessage({ type: "go", drive: "z", t: Date.now() });
    }
    if (msg.overlaySab) {
      mod.bwOverlaySab = msg.overlaySab;
      mod.bwOverlayOnGo = () => self.postMessage({ type: "go", drive: "overlay", t: Date.now() });
    }
    if (msg.overlayHost) mod.bwOverlayHost = msg.overlayHost;
    if (msg.zDriveHost) mod.bwZDriveHost = msg.zDriveHost;
  }
  applyYoreHooks(self.Module);

  // Capture Wine stderr/stdout into strace with side=wine (printErr path).
  const prevEmit = emitStrace;
  const wineAwareEmit = (side, op, args, result, dt) => {
    if (op === "wine" || op === "wine_err") {
      lastWineLine = String(args || "");
      prevEmit("wine", op === "wine_err" ? "wine_err" : "wine", args, result, dt);
      return;
    }
    prevEmit(side, op, args, result, dt);
  };
  // Rebind BoxedWineBoot.onStrace + Module.bwStrace to wine-aware emitter.
  self.BoxedWineBoot.onStrace = (op, args, result, dt) =>
    wineAwareEmit("worker", op, args, result, dt);

  emitStrace("worker", "boot_enter", "program=" + launchProg, "ok");
  emitStrace(
    "worker",
    "environment",
    "cores=" +
      (self.navigator && self.navigator.hardwareConcurrency
        ? self.navigator.hardwareConcurrency
        : 0) +
      " ua=" +
      JSON.stringify((self.navigator && self.navigator.userAgent) || "unknown"),
    "ok",
  );
  self.postMessage({ type: "status", message: "Loading BoxedWine…" });
  const tBoot = Date.now();
  importScripts(msg.vendorBase + "yore-boot.js");
  emitStrace("worker", "importScripts", "yore-boot.js", "ok", Date.now() - tBoot);
  applyYoreHooks(self.Module);
  self.Module.bwStrace = (op, args, result, dt) => wineAwareEmit("worker", op, args, result, dt);
  const tBw = Date.now();
  importScripts(msg.vendorBase + "boxedwine.js");
  emitStrace("worker", "importScripts", "boxedwine.js", "ok", Date.now() - tBw);
  startLaunchTick();
}
