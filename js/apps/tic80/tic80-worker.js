/* eslint-disable */
// @ts-nocheck — classic worker with intentional fake-DOM/Audio globals +
// importScripts of the prebuilt TIC-80 glue; checkJs can't model these.
// tic80-worker.js — runs the prebuilt TIC-80 (vendor/tic80/tic80.js) OFF the
// browser main thread, inside this dedicated Web Worker (issue #280).
//
// Same model as scummvm-worker.js: the wasm is single-threaded (TIC-80 uses
// emscripten_set_main_loop, no pthreads/ASYNCIFY), so running it in one worker
// keeps it single-threaded while freeing the main thread — no PROXY_TO_PTHREAD,
// no deadlock. We don't rebuild TIC-80 from source: the prebuilt classic-script
// glue works as-is here because each launch is a FRESH worker (the host
// terminates + respawns), so its globals never collide across launches.
//
// The worker owns no DOM and no AudioContext, so the host (engine.js) transfers
// an OffscreenCanvas (SDL renders into it via WebGL), forwards input we inject
// into SDL, and plays the PCM we ship out. It also owns TIC-80's filesystem:
// the persist dir (IDBFS) lives here, so the cart seed/mirror runs here too —
// the host keeps a shadow copy and drives it over messages.
//
// Protocol (host ⇄ worker):
//   →  { type:"boot", canvas, base }
//   →  { type:"input", ev:"mouse"|"key", ... }
//   →  { type:"fs-write"|"fs-remove"|"fs-mkdir", rel, bytes? }  (inbound mirror)
//   →  { type:"keys", text }   type console input (load/run a cart)
//   →  { type:"quit" }         final IDBFS flush
//   ←  { type:"ready"|"console-ready"|"persist-ready"|"fstree"|"audio"|"log"|"err" }

// ───────────────────────── error/exit handling ───────────────────────────────
// emscripten exits main() by throwing "unwind" (set_main_loop simulate-infinite
// loop). Swallow it (else it reaches onerror → the host's BSOD). Also swallow
// TIC-80's `/api?fn=version` update-check XHR error (a cross-origin call to
// tic80.com — blocked by pc's no-remote-deps/COEP policy regardless).
self.addEventListener("error", (e) => {
  const msg = (e && e.message) || "";
  if (msg.includes("unwind") || e?.error === "unwind" || msg.includes("XMLHttpRequest")) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
});
// Block TIC-80's version-check XHR outright (privacy + it 404s/throws here).
const __xhrOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, url, ...rest) {
  if (typeof url === "string" && url.includes("/api?fn=")) {
    // Point it at a never-resolving same-origin no-op so nothing throws.
    return __xhrOpen.call(this, method, "data:text/plain,", ...rest);
  }
  return __xhrOpen.call(this, method, url, ...rest);
};

// ───────────────────────── DOM stubs ─────────────────────────────────────────
const __noop = () => {};
function domTarget(extra) {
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
const mkEl = () => ({
  style: {},
  addEventListener: __noop,
  removeEventListener: __noop,
  dispatchEvent: __noop,
  getContext: () => null,
  setAttribute: __noop,
  appendChild: __noop,
  click: __noop,
});
self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
self.document = domTarget({
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementsByClassName: () => [mkEl()],
  getElementsByTagName: () => [mkEl()],
  createElement: () => mkEl(),
  createElementNS: () => mkEl(),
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
self.window = domTarget({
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

// ───────────────────────── AudioContext polyfill (ship PCM to host) ───────────
const AUDIO_SAMPLE_RATE = 44100;
let audioDriver = null;
function makeFakeAudioContext() {
  const sampleRate = AUDIO_SAMPLE_RATE;
  return {
    sampleRate,
    state: "running",
    currentTime: 0,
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
          self.postMessage({ type: "err", text: "audio: " + ((e && e.message) || e) });
          return;
        }
        self.postMessage(
          { type: "audio", sampleRate, bufferSize, channels: planar },
          planar.map((a) => a.buffer),
        );
      }, periodMs);
      audioDriver = { stop: () => clearInterval(timer) };
      return node;
    },
    createBuffer: (ch, len, rate) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: rate,
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => ({ connect: __noop, start: __noop, stop: __noop, buffer: null }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
self.AudioContext = makeFakeAudioContext;
self.webkitAudioContext = makeFakeAudioContext;

// ───────────────────────── input injection ───────────────────────────────────
// MouseEvent/KeyboardEvent aren't constructable in a worker; dispatch generic
// Events with the fields emscripten reads. TIC-80 polls a HELD-key state array
// each frame, so the host sends real keydown/keyup pairs and we mirror them.
let offscreen = null;
function injectMouse(d) {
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
  // SDL2 registers keyboard on window. Dispatch keydown/keyup there.
  self.window.dispatchEvent(ev);
  // Characters reach TIC-80 via SDL_TEXTINPUT, which SDL2 derives from the
  // `keypress` event — not keydown. So for a printable keydown, also emit a
  // keypress (charCode = the actual char, respecting shift). Without this,
  // letters never echo (only action keys like Enter, which are keydown-state).
  if (d.kind === "keydown" && typeof d.key === "string" && d.key.length === 1) {
    const cc = d.charCode || d.key.charCodeAt(0);
    const kp = new Event("keypress", { bubbles: true, cancelable: true });
    Object.assign(kp, {
      key: d.key,
      code: d.code,
      keyCode: cc,
      which: cc,
      charCode: cc,
      ctrlKey: !!d.ctrl,
      shiftKey: !!d.shift,
      altKey: !!d.alt,
      metaKey: !!d.meta,
      view: self.window,
      preventDefault: __noop,
      stopPropagation: __noop,
      getModifierState: () => false,
    });
    self.window.dispatchEvent(kp);
  }
}
// Type console input by synthesizing keydown/keyup held across frames (TIC-80
// samples the held-key array once per frame; a same-tick down+up is invisible).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function typeKeys(text) {
  for (const ch of text) {
    if (ch === "\n") {
      injectKey({ kind: "keydown", key: "Enter", code: "Enter", keyCode: 13 });
      await sleep(50);
      injectKey({ kind: "keyup", key: "Enter", code: "Enter", keyCode: 13 });
      await sleep(34);
    } else {
      const code = "Key" + ch.toUpperCase();
      injectKey({
        kind: "keydown",
        key: ch,
        code,
        keyCode: ch.toUpperCase().charCodeAt(0),
        charCode: ch.charCodeAt(0),
      });
      await sleep(34);
      injectKey({ kind: "keyup", key: ch, code, keyCode: ch.toUpperCase().charCodeAt(0) });
      await sleep(16);
    }
  }
}

// ───────────────────────── filesystem / persist mirror ───────────────────────
let vmFS = null;
let persistDir = null;
let syncing = false;
const EXCLUDE_TOP = new Set([".local", ".tic80config"]);
const isHidden = (n) => n.startsWith(".");

function fsMkdirp(dir) {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    try {
      vmFS.stat(cur);
    } catch {
      try {
        vmFS.mkdir(cur);
      } catch {}
    }
  }
}
function rmrf(abs) {
  let st;
  try {
    st = vmFS.stat(abs);
  } catch {
    return;
  }
  if (vmFS.isDir(st.mode)) {
    for (const n of vmFS.readdir(abs)) {
      if (n === "." || n === "..") continue;
      rmrf(abs + "/" + n);
    }
    try {
      vmFS.rmdir(abs);
    } catch {}
  } else {
    try {
      vmFS.unlink(abs);
    } catch {}
  }
}
// Walk the persist dir → [ [rel, Uint8Array], ... ] (excludes hidden/engine top).
function readTree() {
  const out = [];
  const walk = (rel) => {
    const abs = rel ? persistDir + "/" + rel : persistDir;
    let names;
    try {
      names = vmFS.readdir(abs);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "." || name === "..") continue;
      if (!rel && (isHidden(name) || EXCLUDE_TOP.has(name))) continue;
      const childRel = rel ? rel + "/" + name : name;
      let st;
      try {
        st = vmFS.stat(persistDir + "/" + childRel);
      } catch {
        continue;
      }
      if (vmFS.isDir(st.mode)) walk(childRel);
      else {
        try {
          out.push([childRel, vmFS.readFile(persistDir + "/" + childRel)]);
        } catch {}
      }
    }
  };
  walk("");
  return out;
}
function postTree(kind) {
  if (!persistDir) return;
  const tree = readTree();
  self.postMessage({ type: kind, tree }, tree.map(([, b]) => b.buffer).filter(Boolean));
}
function flushSaves(done) {
  if (!vmFS || syncing) {
    done && done();
    return;
  }
  syncing = true;
  try {
    vmFS.syncfs(false, () => {
      syncing = false;
      done && done();
    });
  } catch {
    syncing = false;
    done && done();
  }
}

// ───────────────────────── boot ───────────────────────────────────────────────
function boot(msg) {
  const base = msg.base;
  offscreen = msg.canvas;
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

  self.Module = {
    canvas: offscreen,
    arguments: [],
    locateFile: (p) => (p === "tic80.wasm" ? base + "vendor/tic80/tic80.wasm" : p),
    showAddPopup: (cb) => cb(null, null),
    print: (t) => {
      const s = String(t);
      self.postMessage({ type: "log", text: s });
      if (s.includes("type help")) self.postMessage({ type: "console-ready" });
    },
    printErr: (t) => self.postMessage({ type: "err", text: String(t) }),
    setStatus: __noop,
    monitorRunDependencies: __noop,
    onRuntimeInitialized: () => self.postMessage({ type: "ready" }),
  };
  try {
    importScripts(base + "vendor/tic80/tic80.js");
  } catch (err) {
    self.postMessage({ type: "err", text: "BOOT FAILED: " + ((err && err.message) || err) });
    return;
  }
  vmFS = self.FS;

  // Register the OffscreenCanvas with the glue's selector map (no codemod
  // needed — the prebuilt uses specialHTMLTargets; getCanvasElementSize also
  // round-trips through the bare id).
  if (self.specialHTMLTargets)
    for (const k of ["#canvas", "canvas", "#tic80-canvas", "tic80-canvas"])
      self.specialHTMLTargets[k] = offscreen;

  // TIC-80's only vmFS.mount is the IDBFS persist dir — capture wherever its C
  // code points it (an XDG path) instead of hardcoding.
  const origMount = vmFS.mount.bind(FS);
  vmFS.mount = (type, opts, dir) => {
    if (dir && dir !== "/" && !persistDir) persistDir = String(dir).replace(/\/+$/, "");
    return origMount(type, opts, dir);
  };
  // syncfs(true) hydrates once at startup → post the tree + persist-ready (the
  // host applies the cart seed via fs-write). syncfs(false) after each save →
  // post the tree (the host diffs → mirrors changed carts to the VFS).
  let hydrated = false;
  const origSyncfs = vmFS.syncfs.bind(FS);
  vmFS.syncfs = (populate, callback) => {
    if (typeof populate === "function") {
      callback = populate;
      populate = false;
    }
    return origSyncfs(populate, (err) => {
      try {
        callback?.(err);
      } catch (e) {
        if (e !== "unwind") throw e;
      } finally {
        if (err) self.postMessage({ type: "err", text: "syncfs: " + err });
        else if (populate && !hydrated && persistDir) {
          hydrated = true;
          postTree("persist-ready");
        } else if (!populate && persistDir) postTree("fstree");
      }
    });
  };
}

self.onmessage = async (e) => {
  const m = e.data;
  switch (m.type) {
    case "boot":
      boot(m);
      break;
    case "input":
      try {
        m.ev === "key" ? injectKey(m) : injectMouse(m);
      } catch {}
      break;
    case "keys":
      typeKeys(m.text);
      break;
    case "fs-write":
      if (persistDir && m.rel) {
        try {
          fsMkdirp((persistDir + "/" + m.rel).split("/").slice(0, -1).join("/"));
          vmFS.writeFile(persistDir + "/" + m.rel, m.bytes);
        } catch {}
      }
      break;
    case "fs-remove":
      if (persistDir && m.rel) rmrf(persistDir + "/" + m.rel);
      break;
    case "fs-mkdir":
      if (persistDir && m.rel) fsMkdirp(persistDir + "/" + m.rel);
      break;
    case "quit":
      try {
        audioDriver && audioDriver.stop();
      } catch {}
      flushSaves(() => self.postMessage({ type: "quit-done" }));
      break;
  }
};
