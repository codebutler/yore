/* eslint-disable */
// @ts-nocheck — classic worker: fake DOM + importScripts of Emscripten glue.
// boxed-worker.ts — runs vendored BoxedWine (vendor/boxedwine/) OFF the main
// thread. Phase 0: framed single OffscreenCanvas (SkiFree / Wine6 FS).
//
// Protocol:
//   → { type:"boot", canvas, vendorBase, rootZip, appZip?, program?, resolution?, sound? }
//   → { type:"input", … }   (reserved)
//   → { type:"quit" }
//   ← { type:"status"|"ready"|"log"|"fatal"|"exited" }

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

self.onmessage = (ev) => {
  const msg = ev.data || {};
  if (msg.type === "boot") {
    boot(msg).catch((err) => {
      self.postMessage({
        type: "fatal",
        message: (err && err.message) || String(err),
      });
    });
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
  // Point fake getElementById("canvas") / querySelector("#canvas") at the
  // real OffscreenCanvas — Emscripten's JSEvents looks up "#canvas" by selector.
  elements.canvas = canvas;

  self.BoxedWineBoot = {
    canvas,
    vendorBase: msg.vendorBase,
    rootZip: msg.rootZip || "boxedwine.zip",
    appZip: msg.appZip || "",
    program: msg.program || "",
    programArgs: msg.programArgs || "",
    resolution: msg.resolution || "800x600",
    sound: !!msg.sound,
    onStatus: (m) => self.postMessage({ type: "status", message: m }),
    onLog: (m) => self.postMessage({ type: "log", message: m }),
  };

  // pc-net.js (linked into boxedwine.js) reads these off Module before any
  // guest socket syscall. netSab is optional only if the main driver omitted it.
  self.Module = self.Module || {};
  function applyNetHooks(mod) {
    if (!msg.netSab || !mod) return;
    mod.bwNetSab = msg.netSab;
    mod.bwNetOnGo = () => self.postMessage({ type: "go", drive: "net" });
    mod.bwNetHeartbeat = () => self.postMessage({ type: "heartbeat" });
    // Workers have no localStorage — main thread passes bwNetDebug on boot.
    if (msg.bwNetDebug) mod.bwNetDebug = true;
  }
  applyNetHooks(self.Module);

  self.postMessage({ type: "status", message: "Loading BoxedWine…" });
  importScripts(msg.vendorBase + "pc-boot.js");
  // pc-boot.js assigns self.Module = { preRun, canvas, … } — re-apply net hooks
  // after that overwrite so the js-library still sees them.
  applyNetHooks(self.Module);
  importScripts(msg.vendorBase + "boxedwine.js");
  self.postMessage({ type: "ready" });
}
