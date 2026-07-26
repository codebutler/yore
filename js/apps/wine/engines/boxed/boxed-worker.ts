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

function fakeEl(id, extra) {
  return Object.assign(
    makeDomTarget({
      id,
      style: {},
      value: "",
      innerHTML: "",
      textContent: "",
      hidden: false,
      checked: false,
      disabled: false,
      width: 800,
      height: 600,
      getContext: () => null,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
      }),
      click: __noop,
      focus: __noop,
      blur: __noop,
      appendChild: __noop,
      removeChild: __noop,
      setAttribute: __noop,
      getAttribute: () => null,
      remove: __noop,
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
self.document = makeDomTarget({
  getElementById: (id) => elements[id] || fakeEl(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => fakeEl(tag),
  documentElement: { style: {} },
  body: { style: {}, appendChild: __noop },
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
  location: { href: "http://boxedwine.local/", hash: "", search: "" },
  requestAnimationFrame: (cb) => setTimeout(() => cb(performance.now()), 16),
  cancelAnimationFrame: clearTimeout,
  matchMedia: () => ({
    matches: false,
    addEventListener: __noop,
    removeEventListener: __noop,
  }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  alert: __noop,
  onerror: null,
});
// Emscripten / shell often read these as globals.
self.alert = __noop;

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

  // Point fake getElementById("canvas") at the real OffscreenCanvas for any
  // glue that still looks it up; Module.canvas is set explicitly in pc-boot.
  elements.canvas = canvas;

  self.BoxedWineBoot = {
    canvas,
    vendorBase: msg.vendorBase,
    rootZip: msg.rootZip || "boxedwine.zip",
    appZip: msg.appZip || "",
    program: msg.program || "",
    resolution: msg.resolution || "800x600",
    sound: !!msg.sound,
    onStatus: (m) => self.postMessage({ type: "status", message: m }),
    onLog: (m) => self.postMessage({ type: "log", message: m }),
  };

  self.postMessage({ type: "status", message: "Loading BoxedWine…" });
  importScripts(msg.vendorBase + "pc-boot.js");
  importScripts(msg.vendorBase + "boxedwine.js");
  self.postMessage({ type: "ready" });
}
