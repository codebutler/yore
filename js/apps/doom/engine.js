// DOOM engine wrapper — loads vendor/doom/doom.js (emscripten glue +
// wasm) and binds it to the cb-window's <canvas>. Keeps the wider app
// agnostic to which DOOM port is vendored: today it's
// chocolate-doom-via-cloudflare/doom-wasm, but any emscripten/SDL2 build
// with the same Module shape works.
//
// Two boot modes:
//   - 'local'   : single-player. Engine pulls keyboard from the canvas
//                 directly (SDL2 backend). No external ticcmd injection.
//   - 'netplay' : lockstep. Engine still pulls keys, but emits per-tick
//                 ticcmds via the netcode layer and waits for peers
//                 before advancing. Wired in Phase C.
//
// The vendored glue script (doom.js) is a classic Emscripten output —
// not an ES module — so we load it via a <script> tag and hand it our
// pre-populated Module config. Module reads our preRun to populate the
// in-memory FS with doom1.wad before the engine starts.

const SCRIPT_URL = 'vendor/doom/doom.js';
const WAD_URL    = 'vendor/doom/doom1.wad';

// Base chocolate-doom args. Netplay callers append
//   -server -wss <stub-url>      (host / chocolate-doom server, UID=1)
//   -connect 1 -wss <stub-url>   (client, connects to server UID=1)
// via bootEngine({ extraArgs: [...] }). The -wss URL doesn't matter —
// our polyfill in net.js intercepts WebSocket construction and routes
// packets over Trystero — but chocolate-doom needs *some* string so
// M_CheckParmWithArgs("-wss", 1) succeeds.
//
//   -iwad doom1.wad   : the shareware WAD we preload into emscripten's FS
//   -window           : windowed mode (browser builds ignore -fullscreen
//                       anyway, but spell it out for intent)
//   -nogui            : skip the launcher dialog
//   -nomusic          : until we wire an audio policy that's
//                       deterministic for netplay
//   -2                : 2x scaling factor → SDL window 640×400 (combined
//                       with aspect_ratio_correct=1 in default.cfg →
//                       640×480 4:3). Without this, chocolate-doom asks
//                       SDL to pick a window size from detected screen
//                       dimensions; in wasm that returns junk.
const BASE_ARGS = ['-iwad', 'doom1.wad', '-window', '-nogui', '-nomusic', '-2'];

let engineHandle = null;        // resolved after first bootEngine()
let bootPromise  = null;        // in-flight boot, dedup'd across callers

export function getEngine() { return engineHandle; }

// Silence DOOM when the cb-window is closed. Called from index.js' quit
// (which the registry's maybeQuit fires when the last window goes away).
//
// We CAN'T actually stop the wasm runtime: this build's exported runtime
// methods are limited to ['FS','ccall'] (see configure.ac:118 upstream),
// so pauseMainLoop / cancelMainLoop / forceExit are all out of reach.
// We also can't `delete window.Module` to make a fresh boot — doom.js
// declares `var Module` at script top-level, so the global IS the wasm's
// only handle to its own runtime; deleting it crashes the next tick with
// "Module is not defined" out of exitRuntime → callRuntimeCallbacks.
//
// Practical fix: suspend the SDL2 AudioContext. The game keeps ticking
// invisibly in the background until the page reloads, but it's silent
// and the canvas is hidden along with the cb-window. Re-opening DOOM
// resumes the audio.
export function shutdownEngine() {
  if (!engineHandle) return;
  suspendAudio(engineHandle.module);
}

// Mirror — called from index.js show() when the window is re-opened
// after a previous shutdown, so the audio comes back.
export function resumeEngine() {
  if (!engineHandle) return;
  const ac = audioContextOf(engineHandle.module);
  if (ac?.state === 'suspended') {
    try { ac.resume(); } catch {}
  }
}

function audioContextOf(m) {
  // SDL2's emscripten port stashes the AudioContext at Module.SDL2.audioContext.
  // Some versions use Module.audioContext directly. Check both.
  return m?.SDL2?.audioContext || m?.audioContext || null;
}

function suspendAudio(m) {
  const ac = audioContextOf(m);
  if (ac && typeof ac.suspend === 'function') {
    try { ac.suspend(); } catch {}
  }
}

export async function bootEngine({ canvas, stage, extraArgs = [] } = {}) {
  if (engineHandle) return engineHandle;
  if (bootPromise)  return bootPromise;
  if (!canvas) throw new Error('bootEngine: canvas is required');

  bootPromise = (async () => {
    // The vendored wasm assumes the canvas has id="canvas" because SDL2's
    // emscripten backend looks it up by id. Our template sets that, but
    // assert here so a future template rename doesn't silently break
    // input routing.
    if (canvas.id !== 'doom-canvas' && canvas.id !== 'canvas') {
      console.warn('[doom] canvas id is', canvas.id, '— SDL2 input may not route correctly');
    }

    // Fetch the WAD up front. We hand a Uint8Array to Module via preRun
    // (FS.createDataFile) rather than letting emscripten fetch it again
    // — that way the wasm sees the bytes synchronously the moment it
    // initializes its FS, no second round-trip.
    const wadBytes = await fetchWad();

    // Module config matches the shape the upstream index.html uses,
    // with our canvas substituted. We DON'T set noInitialRun: true —
    // the upstream index.html only does that because its `callMain` is
    // in the same <script> scope; ours isn't (callMain is local to
    // doom.js, never exported on Module). Letting the runtime auto-run
    // main with `Module.arguments` as argv is the only path that works
    // without patching the glue.
    let ready;
    const readyPromise = new Promise((resolve, reject) => {
      ready = { resolve, reject };
      // Belt-and-suspenders timeout — if the wasm never initializes the
      // UI feedback is the placeholder; surface a console error instead
      // of hanging forever.
      setTimeout(() => reject(new Error('doom: wasm runtime never initialized')), 30_000);
    });

    const args = [...BASE_ARGS, ...extraArgs];
    const Module = {
      canvas,
      arguments: args,
      // The emscripten glue is hardcoded to fetch `websockets-doom.wasm`
      // (its build-time output name). build.sh renames the artifact to
      // doom.wasm; this locateFile callback rewrites the path so the
      // rename is invisible to the glue.
      locateFile: (path, prefix) => {
        if (path === 'websockets-doom.wasm') return 'vendor/doom/doom.wasm';
        return prefix + path;
      },
      preRun: () => {
        Module.FS.createDataFile('/', 'doom1.wad', wadBytes, true, false);
        // Pre-seed default.cfg with aspect_ratio_correct=1. With that
        // on, `-2` makes chocolate-doom build a 640×480 (4:3) SDL
        // window instead of 640×400 (8:5). Matches the original DOOM
        // pixel aspect (CRTs stretched 320×200 to fill a 4:3 tube).
        const cfg = 'aspect_ratio_correct      1\n';
        Module.FS.createDataFile('/', 'default.cfg', cfg, true, true);
      },
      // Fires after wasm instantiates but BEFORE the runtime auto-calls
      // main (see doom.js:9770-9771). Our resolve() unblocks bootEngine;
      // the runtime then runs main(argc, argv) with Module.arguments.
      onRuntimeInitialized: () => { ready.resolve(); },
      print:    (text) => console.log('[doom]', text),
      printErr: (text) => console.warn('[doom]', text),
      setStatus: () => {},  // suppress emscripten's "Preparing..." noise
      monitorRunDependencies: () => {},
    };

    // Make Module visible to the classic script before it loads — most
    // emscripten outputs read `window.Module` at top level.
    window.Module = Module;

    await loadClassicScript(SCRIPT_URL);
    await readyPromise;

    engineHandle = {
      module: Module,
      canvas,
      // Phase B/C will replace these with real implementations that
      // hook into doomgeneric's tick boundary. For now they're no-ops
      // so callers can write against the surface today.
      tick()           { /* runs internally; emscripten loop */ },
      feedKey()        { /* SDL2 captures keys via the canvas */ },
      getFramebuffer() { return null; /* Phase B: read from Module.HEAPU8 */ },
      pause()          { /* Phase B: gate the main loop */ },
      resume()         { /* Phase B */ },
      reset()          { /* Phase B/C: rebind seed + restart */ },
      destroy() {
        try { Module._free?.(0); } catch {}
        if (window.Module === Module) delete window.Module;
        engineHandle = null;
      },
    };

    // Canvas needs focus for SDL2 to receive keys. Mouse-click into the
    // canvas already focuses it (tabindex=-1 in the template); set
    // initial focus here so keyboard-only users can start playing
    // immediately on window open.
    canvas.focus();
    return engineHandle;
  })().catch((err) => {
    bootPromise = null; // allow retry after failure
    throw err;
  });

  return bootPromise;
}

async function fetchWad() {
  const res = await fetch(WAD_URL);
  if (!res.ok) throw new Error('doom: WAD fetch failed (' + res.status + ' ' + WAD_URL + ')');
  return new Uint8Array(await res.arrayBuffer());
}

function loadClassicScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload  = () => resolve();
    s.onerror = () => reject(new Error('doom: script load failed (' + url + ')'));
    document.head.appendChild(s);
  });
}
