// shim.ts — the minimal "DOM" the vendored wine-assembly runtime needs to run
// inside a dedicated worker (issue #594). Must be installed BEFORE
// importScripts() of the vendored classic scripts: they link through
// `window.*` reads AT LOAD TIME (host-imports.js reads window.memUtils /
// window.dibLib; renderer-input.js registers window.installInputHandlers;
// storage.js snapshots Object.keys(localStorage)), so every global here has to
// exist first.
//
// What gets installed, and why:
//   - window = globalThis — the load-time `window.*` registrations/reads all
//     resolve against the worker global; window.addEventListener (audio-unlock
//     wiring in host-imports) lands on the WorkerGlobalScope harmlessly.
//   - requestAnimationFrame/cancelAnimationFrame — defining `window` flips
//     renderer.js `_isNode` to false, and its scheduleRepaint() then calls
//     requestAnimationFrame, which dedicated workers can't be relied on to
//     have. A setTimeout(…, 16) stub keeps the repaint pump running.
//   - document — just enough surface for host.js (getElementById('log' /
//     'compile-status') → null; ensureUiFontsReady → the worker's real
//     FontFaceSet, which resolves empty exactly like the main-thread path
//     since Yore ships no W95FA font — metrics parity holds because renderer.js
//     draws with a system font stack).
//   - localStorage — the registry/INI backend (storage.js). Its OWN ENUMERABLE
//     properties ARE the entries (storage.js enumerates Object.keys(localStorage)),
//     seeded from the main thread's reg:/ini: snapshot; getItem/setItem/
//     removeItem are non-enumerable and write through to the main thread so
//     the real localStorage stays the source of truth.
//   - open(url) — host-imports' ShellExecute does window.open; forwarded to
//     the main thread to open for real.
//   - customElements — inert stub (insurance: webaudio-tinysynth is skipped
//     from WORKER_RUNTIME_SCRIPTS, but a define() call must not throw).
//   - AudioContext — the worker/audio.ts proxy class: host.js primeAudio and
//     host-imports' voice/MIDI code build their node graphs against it, and
//     every mutation forwards to the real context on the main thread
//     (audio-ops). tinysynth stays skipped, so MIDI takes the oscillator
//     fallback, which the proxy fully covers.

export interface WorkerShimOpts {
  /** Snapshot of the page's reg:/ini: localStorage keys at boot. */
  storageSeed: Record<string, string>;
  /** Write-through for guest registry/INI mutations (value null = remove). */
  onStorageSet: (key: string, value: string | null) => void;
  /** ShellExecute of a URL inside the guest (window.open). */
  onOpenUrl: (url: string) => void;
  /** The audio proxy's constructor, installed as the global AudioContext. */
  audioContextClass: new (opts?: { sampleRate?: number }) => unknown;
}

/** A minimal inert element for the rare document.createElement() the runtime
 *  does for non-canvas tags (e.g. the download <a> — dead behind has_dom=0,
 *  but must not throw if reached). */
function makeElementStub(): Record<string, unknown> {
  return {
    style: {},
    click() {},
    remove() {},
    setAttribute() {},
    appendChild() {},
    href: "",
    download: "",
  };
}

export function installWorkerShim(opts: WorkerShimOpts): void {
  const g = globalThis as Record<string, unknown>;

  // window === globalThis: every `window.foo = …` registration and
  // `window.foo` read in the vendored classic scripts resolves globally.
  g.window = globalThis;

  // renderer.js sees `typeof window !== 'undefined'` → _isNode=false → its
  // scheduleRepaint() uses requestAnimationFrame. Stub it on a 16ms timer
  // (installed unconditionally so the repaint pump never depends on whether
  // this browser exposes rAF to dedicated workers).
  g.requestAnimationFrame = (cb: (t: number) => void): number =>
    setTimeout(() => cb(performance.now()), 16);
  g.cancelAnimationFrame = (id: number): void => clearTimeout(id);

  g.document = {
    getElementById: () => null,
    createElement(tag: string): unknown {
      // The runtime's offscreen surfaces: a real OffscreenCanvas (2d context,
      // drawImage-able) — everything else gets an inert stub.
      return String(tag).toLowerCase() === "canvas" ? new OffscreenCanvas(1, 1) : makeElementStub();
    },
    body: {
      appendChild() {},
      removeChild() {},
      classList: { add() {}, remove() {}, contains: () => false },
    },
    // host.js ensureUiFontsReady does document.fonts.load('11px "W95FA"') etc.
    // The worker's real FontFaceSet resolves those loads empty (Yore ships no
    // such fonts) — identical to the main-thread path.
    fonts: (globalThis as { fonts?: unknown }).fonts ?? {
      load: async () => [],
      ready: Promise.resolve(),
    },
    addEventListener() {},
    removeEventListener() {},
    getSelection: () => null,
  };

  // localStorage: entries are OWN ENUMERABLE props (storage.js keys() is
  // Object.keys(localStorage)); the accessor methods are non-enumerable so
  // they never show up as registry keys.
  const ls: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opts.storageSeed)) ls[k] = v;
  Object.defineProperty(ls, "getItem", {
    value: (k: string) => (typeof ls[k] === "string" ? ls[k] : null),
    enumerable: false,
  });
  Object.defineProperty(ls, "setItem", {
    value: (k: string, v: unknown) => {
      const s = String(v);
      ls[k] = s;
      opts.onStorageSet(k, s);
    },
    enumerable: false,
  });
  Object.defineProperty(ls, "removeItem", {
    value: (k: string) => {
      delete ls[k];
      opts.onStorageSet(k, null);
    },
    enumerable: false,
  });
  g.localStorage = ls;

  // window.open — host-imports' ShellExecute path for http(s) links.
  g.open = (url?: unknown): null => {
    opts.onOpenUrl(String(url));
    return null;
  };

  g.customElements = { define() {}, get: () => undefined };

  // The audio bridge: the vendored code's `new AudioContext(…)` builds a
  // proxy graph whose ops replay on the main thread's real context.
  g.AudioContext = opts.audioContextClass;
}
