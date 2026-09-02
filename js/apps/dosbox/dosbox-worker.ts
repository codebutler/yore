/* eslint-disable */
// @ts-nocheck — classic worker with intentional fake-DOM/Audio globals
// (self.window, self.document, self.AudioContext) + importScripts of the
// js-dos UMD loader; checkJs can't model these.
// dosbox-worker.js — runs the single-threaded `wdosbox` DOSBox build OFF the
// browser main thread, inside this dedicated Web Worker (#660, the DOSBox leg
// of the sync-VFS substrate). Same harness as scummvm-worker.ts; the pieces
// that differ are called out inline.
//
// Why a worker: DOSBox's FS must live on a thread that can block on
// Atomics.wait, so the VFSFS mount (C:\ → pc's /Home/Library/DOS) can service
// each guest FS request synchronously against the async desktop VFS over a
// SharedArrayBuffer. On the main thread Atomics.wait is illegal.
//
// We keep the vendored js-dos 6.22 loader (its conf/extract/fs/main/ci
// conveniences), driving it here rather than on the page. js-dos loads
// `wdosbox` via `eval.call(window, …)`, so a `self.window` stub carries it into
// the worker; passing an `onprogress` option short-circuits js-dos's DOM-
// building `DosUi` (it does `canvas.parentElement.replaceChild(...)`), so no
// page DOM is touched.
//
// Message protocol (host ⇄ worker):
//   →  { type:"boot", canvas, base, sab, mount?, program? }
//   →  { type:"input", ev:"mouse"|"key", ... }
//   →  { type:"rescan" }   drop DOSBox's mounted-dir cache (external VFS change)
//   →  { type:"quit" }
//   ←  { type:"go" | "ready" | "log" | "err" | "audio" | "title" | "exit" }

// ───────────────────────── DOM stubs (no document/window/screen in a worker) ──
// wdosbox is SDL1 emscripten: it registers keydown/keyup on
// `Module.keyboardListeningElement || document` and mouse handlers on the
// canvas, and reads window/screen sizes. Give it real EventTargets so our
// injected input reaches its handlers, plus the props it reads. js-dos also
// needs `window` (it does `this.global = window` and evals wdosbox with
// `this === window`).
const __noop = () => {};
// Surface uncaught wdosbox/js-dos errors (which fire during async wasm init,
// outside boot()'s try/catch) with a full stack so the host can log them.
self.addEventListener("error", (e) => {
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
});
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
// `window` MUST be the worker global (self), exactly like the main thread.
// js-dos evals wdosbox's UMD indirectly (`eval.call(window, src)` → global
// scope) and the UMD assigns its factory to the bare global `exports`, which
// js-dos then reads back as `window.exports.WDOSBOX`. That only lines up if
// `window === self` (so `self.exports` and `window.exports` are the same
// object). With `self.window` a separate stub the export vanishes and js-dos'
// `new WDOSBOX` throws "e is not a constructor". Assigning the DOM props onto
// `self` also makes bare `document`/`screen`/`requestAnimationFrame` (which
// SDL1's glue reads) resolve in global scope.
self.window = self;
self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
// SDL1's lookupKeyCodeForEvent reads KeyboardEvent.DOM_KEY_LOCATION_RIGHT to
// distinguish left/right modifiers. KeyboardEvent isn't defined in workers
// (Window-only), so without this stub every non-A–Z key — and, once the
// keyboardMap holds one, every blur-driven unpress — throws ReferenceError
// inside SDL_PollEvent and the guest never sees another keystroke.
self.KeyboardEvent = self.KeyboardEvent || {
  DOM_KEY_LOCATION_STANDARD: 0,
  DOM_KEY_LOCATION_LEFT: 1,
  DOM_KEY_LOCATION_RIGHT: 2,
  DOM_KEY_LOCATION_NUMPAD: 3,
};
self.document = makeDomTarget({
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  // SDL1 builds intermediate surfaces on `document.createElement("canvas")` and
  // calls getContext("2d") on them — a worker has real OffscreenCanvas, so hand
  // one back (a fake with getContext()→null crashes SDL_FillRect on a null ctx).
  createElement: (tag) => {
    if (String(tag).toLowerCase() === "canvas") {
      const oc = new OffscreenCanvas(1, 1);
      oc.style = makeStyle();
      oc.setAttribute = __noop;
      oc.getAttribute = () => null;
      oc.addEventListener = __noop;
      return oc;
    }
    return { style: makeStyle(), addEventListener: __noop, getContext: () => null };
  },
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
Object.assign(self, {
  innerWidth: 1920,
  innerHeight: 1080,
  devicePixelRatio: 1,
  requestAnimationFrame: (cb) => setTimeout(() => cb(performance.now()), 16),
  cancelAnimationFrame: __noop,
  matchMedia: () => ({ matches: false, addEventListener: __noop, removeEventListener: __noop }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});
// self.location already exists in a worker (read-only WorkerLocation) — leave it.

// wdosbox's ASYNCIFY sleep (`Module.sync_sleep`) and emscripten's setImmediate
// main-loop are written for the main thread: they call `window.postMessage(msg,
// "*")` and resume from the echoed same-window "message" event. In a worker
// `self.postMessage(msg, "*")` throws (the 2nd arg must be a transfer list) and
// wouldn't loop back anyway. Since window === self, intercept the main-thread
// shape (2nd arg a STRING targetOrigin) and re-dispatch it as a same-context
// message event with source === self, so `Module.receive`'s `ev.source === window`
// guard passes. Our own worker→host posts always pass a transfer ARRAY or nothing,
// so they fall through to the real postMessage untouched.
const __hostPostMessage = self.postMessage.bind(self);
self.postMessage = function (msg, opt) {
  if (typeof opt === "string") {
    // Main-thread window.postMessage is ASYNC (a queued task); ASYNCIFY's
    // handleSleep relies on wakeUp firing AFTER the current stack unwinds, so
    // defer the echo — a synchronous dispatch here rewinds mid-unwind and hangs.
    const ev = new MessageEvent("message", { data: msg });
    try {
      Object.defineProperty(ev, "source", { value: self, configurable: true });
    } catch {}
    setTimeout(() => self.dispatchEvent(ev), 0);
    return;
  }
  return __hostPostMessage(msg, opt);
};

// ───────────────────────── AudioContext polyfill (SDL1 push model) ────────────
// Unlike ScummVM (ScriptProcessor pull), wdosbox is SDL1: it PUSHES audio.
// Per queued block it does createBufferSource() + createBuffer(ch,len,freq),
// fills the buffer's channels from the wasm heap via getChannelData(c), sets
// source.buffer, then source.start(playtime) — pacing on audioContext.currentTime
// (it throttles by comparing nextPlayTime to currentTime). So our fake must:
//   • advance currentTime in real wall-clock seconds (or the feed loop starves
//     or floods),
//   • hand out writable planar Float32Arrays from createBuffer/getChannelData,
//   • ship the filled PCM out when the source's start() is called.
// The host schedules the shipped blocks gaplessly on a REAL AudioContext
// (system volume/mute via the shared master gain), ignoring the guest's `when`.
let audioT0 = performance.now();
function makeStubNode(extra) {
  return Object.assign(
    { connect: __noop, disconnect: __noop, gain: { value: 1 }, onended: null },
    extra,
  );
}
function makeFakeAudioContext() {
  return {
    sampleRate: 44100,
    get state() {
      return "running"; // pretend running so SDL never takes its suspended path
    },
    get currentTime() {
      return (performance.now() - audioT0) / 1000;
    },
    destination: {},
    listener: { setPosition: __noop, setOrientation: __noop },
    createBuffer(ch, len, rate) {
      const planar = [];
      for (let c = 0; c < ch; c++) planar.push(new Float32Array(len));
      return {
        numberOfChannels: ch,
        length: len,
        sampleRate: rate,
        duration: len / rate,
        getChannelData: (c) => planar[c],
        _planar: planar,
      };
    },
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null,
        playbackRate: { value: 1 },
        connect: __noop,
        disconnect: __noop,
        stop: __noop,
        start() {
          const b = node.buffer;
          if (!b || !b._planar || !b._planar.length) return;
          const channels = b._planar;
          const transfer = channels.map((a) => a.buffer);
          self.postMessage(
            { type: "audio", sampleRate: b.sampleRate, length: b.length, channels },
            transfer,
          );
        },
      };
      return node;
    },
    // Sound-effect path (decodeAudioData → gain/panner). DOS output uses the
    // streaming path above; stub these so SDL_mixer effects don't throw.
    createGain: () => makeStubNode(),
    createPanner: () => makeStubNode({ setPosition: __noop, panningModel: "equalpower" }),
    decodeAudioData: (_buf, ok) => {
      const empty = {
        numberOfChannels: 1,
        length: 0,
        sampleRate: 44100,
        getChannelData: () => new Float32Array(0),
      };
      if (ok) ok(empty);
      return Promise.resolve(empty);
    },
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
self.AudioContext = makeFakeAudioContext;
self.webkitAudioContext = makeFakeAudioContext;
// SDL's music/decoded-sound path does `new Audio()` (HTMLAudioElement, absent in
// a worker). Stub it so SDL audio init doesn't throw and fall back to nosound.
self.Audio = function () {
  return {
    play: () => Promise.resolve(),
    pause: __noop,
    load: __noop,
    addEventListener: __noop,
    removeEventListener: __noop,
    canPlayType: () => "",
    style: makeStyle(),
  };
};

// ───────────────────────── input injection ───────────────────────────────────
// MouseEvent/KeyboardEvent aren't constructable in a worker; dispatch generic
// Events carrying the fields SDL1's handlers read. DOSBox binds ALL mouse events
// (incl. mouseup) on the canvas; keyboard goes to keyboardListeningElement ||
// document (we leave the default — document — and dispatch keys there).
//
// NEVER Object.assign `target:` onto a synthetic Event — Event.prototype.target
// is getter-only, so assign THROWS mid-flight (Chromium) and the rest of the
// fields never land; the empty catch around input then swallows every keystroke.
// Same footgun executor-worker.ts already documents; dispatchEvent sets target.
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
    deltaMode: d.deltaMode ?? 0,
    detail: d.detail || 0,
    view: self.window,
    relatedTarget: null,
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  offscreen && offscreen.dispatchEvent(ev);
}
function makeKeyEvent(type, d, charCode) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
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
    getModifierState: () => false,
    preventDefault: __noop,
    stopPropagation: __noop,
  });
  return ev;
}
function injectKey(d) {
  // SDL1 registers keydown/keyup/keypress on `keyboardListeningElement || document`.
  self.document.dispatchEvent(makeKeyEvent(d.kind, d));
  // A real keydown of a printable char is followed by a keypress; SDL1 reads its
  // charCode into savedKeydown.keypressCharCode (that's the character DOS's shell
  // types). Our synthetic keydown generates none, so emit it for printable keys.
  if (
    d.kind === "keydown" &&
    typeof d.key === "string" &&
    d.key.length === 1 &&
    !d.ctrl &&
    !d.alt &&
    !d.meta
  ) {
    self.document.dispatchEvent(makeKeyEvent("keypress", d, d.key.charCodeAt(0)));
  }
}

// A CSSStyleDeclaration-shaped stub (emscripten's updateCanvasDimensions calls
// style.setProperty; other glue reads getPropertyValue).
function makeStyle() {
  return {
    setProperty: __noop,
    removeProperty: __noop,
    getPropertyValue: () => "",
    cssText: "",
  };
}

// Give the OffscreenCanvas the DOM surface SDL1 + js-dos probe.
function stubCanvas(cv) {
  if (!cv.style || typeof cv.style.setProperty !== "function") cv.style = makeStyle();
  cv.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: cv.width,
    height: cv.height,
    right: cv.width,
    bottom: cv.height,
  });
  for (const p of ["clientWidth", "clientHeight"]) {
    Object.defineProperty(cv, p, {
      get: () => (p === "clientWidth" ? cv.width : cv.height),
      configurable: true,
    });
  }
  cv.requestPointerLock = __noop;
  cv.exitPointerLock = __noop;
  cv.requestFullscreen = __noop;
  cv.setAttribute = __noop;
  cv.getAttribute = () => null;
  cv.addEventListener = cv.addEventListener?.bind(cv) || __noop;
  cv.focus = __noop;
  cv.parentElement = null;
  cv.toDataURL = () => "data:,";
}

// ───────────────────────── boot ───────────────────────────────────────────────
let ci = null; // js-dos command interface (shell/exit) once main() runs

async function boot(msg) {
  const { base, sab, mount, program } = msg;
  offscreen = msg.canvas;
  stubCanvas(offscreen);

  // Live VFSFS client over the shared SAB (classic worker → dynamic import).
  const here = self.location.href;
  const [{ SyncVfsClient }, { createVfsFs }] = await Promise.all([
    import(new URL("../../kernel/wasi/futex.ts", here).href),
    import(new URL("../../sync-fs/emscripten-vfs-fs.ts", here).href),
  ]);
  const client = sab
    ? new SyncVfsClient(sab, { onGo: () => self.postMessage({ type: "go" }) })
    : null;

  importScripts(base + "vendor/dosbox/js-dos.js"); // defines self.window.Dos
  const Dos = self.window.Dos || self.Dos;
  if (!Dos) throw new Error("dosbox: Dos global missing after load");

  const dos = Dos(offscreen, {
    wdosboxUrl: base + "vendor/dosbox/wdosbox.js",
    // Providing onprogress suppresses js-dos's DOM DosUi entirely.
    onprogress: __noop,
    log: __noop,
    onerror: (m) => self.postMessage({ type: "err", text: "js-dos: " + m }),
  });

  ci = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("dosbox: wasm runtime never initialized")),
      45_000,
    );
    dos.ready(async (fs, main) => {
      try {
        const FS = fs.fs;
        let args = [];
        if (mount && client) {
          // Persistent C: → live VFSFS view of /Home/Library/DOS. js-dos's
          // main() hardcodes `-c "mount c ." -c "c:"` (C: = emscripten root /).
          // Mount VFSFS at /vfs, then append args that unmount C: and remount it
          // onto /vfs, so C: is the live host drive with no bulk copy.
          FS.mkdir("/vfs");
          FS.mount(createVfsFs(FS, client), {}, "/vfs");
          args = ["-c", "mount -u c", "-c", "mount c /vfs -t dir", "-c", "c:"];
        } else if (program && program.zipBytes) {
          const url = URL.createObjectURL(new Blob([program.zipBytes]));
          await fs.extract(url);
          URL.revokeObjectURL(url);
        } else if (program && program.bytes) {
          fs.createFile("C:/" + program.name, program.bytes);
          if (program.run) args = ["-c", program.run];
        }
        clearTimeout(timer);
        Promise.resolve(main(args)).then(resolve, reject);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
  });

  // Route the DOSBox window title (set via the guest) out to the host chrome.
  try {
    if (ci && typeof ci.on === "function")
      ci.on("title", (t) => self.postMessage({ type: "title", text: t }));
  } catch {}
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
      } catch (err) {
        self.postMessage({
          type: "err",
          text: "input: " + ((err && err.message) || err),
        });
      }
      break;
    case "rescan":
      try {
        ci?.shell?.("rescan");
      } catch {}
      break;
    case "quit":
      try {
        ci?.exit?.();
      } catch {}
      self.postMessage({ type: "exit" });
      break;
  }
};
