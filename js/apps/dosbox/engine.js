// DOSBox engine wrapper — loads vendor/dosbox/js-dos.js (the js-dos 6.22
// UMD loader, which in turn pulls wdosbox.js + wdosbox.wasm) and binds the
// emulator to the cb-window's <canvas>.
//
// js-dos 6.22 exposes a global `Dos(canvas, options)` that resolves with
// `{ fs, main }`. Its built-in default config runs `mount c .` + `c:`, so
// `main([])` with no extracted files boots straight to a bare `C:\>`
// prompt on an (empty) virtual disk — exactly the plain DOS shell we want.
//
// The loader is a classic (non-module) script, like the DOOM glue, so we
// inject it via a <script> tag and read `window.Dos` once it's parsed.
// The build is single-threaded (no SharedArrayBuffer), so it runs fine
// under the page's COOP/COEP cross-origin isolation.

const LOADER_URL = "vendor/dosbox/js-dos.js";
const WDOSBOX_URL = "vendor/dosbox/wdosbox.js"; // js-dos derives wdosbox.wasm from this

let loaderPromise = null; // in-flight / resolved <script> load of js-dos.js
let instance = null; // { dos, ci, canvas } once booted
let bootPromise = null; // in-flight boot, dedup'd across callers

// Load the js-dos UMD loader once per session. Resolves with window.Dos.
function loadLoader() {
  const w = /** @type {any} */ (window);
  if (w.Dos) return Promise.resolve(w.Dos);
  if (loaderPromise) return loaderPromise;
  loaderPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = LOADER_URL;
    s.async = true;
    s.onload = () =>
      w.Dos ? resolve(w.Dos) : reject(new Error("dosbox: Dos global missing after load"));
    s.onerror = () => {
      loaderPromise = null;
      reject(new Error("dosbox: loader script failed (" + LOADER_URL + ")"));
    };
    document.head.appendChild(s);
  });
  return loaderPromise;
}

export function getInstance() {
  return instance;
}

// A program to load onto C: before DOSBox starts.
//   { bytes, name, run }  → write `bytes` to C:\<name>, then run `run`
//                           (a DOS command, e.g. "GAME.EXE").
//   { zipUrl }            → extract a zip (object URL) onto C:, land at C:\>.
// Omit entirely for a bare C:\> prompt.
/**
 * @typedef {{ bytes: Uint8Array, name: string, run?: string }
 *   | { zipUrl: string }} DosProgram
 */

// Boot DOSBox onto `canvas`, optionally loading `program` onto C: first.
// Dedup'd: concurrent callers share one boot, and a second call after
// success returns the live instance.
/** @param {{ canvas?: HTMLCanvasElement, program?: DosProgram | null }} [opts] */
export async function bootEngine({ canvas, program = null } = {}) {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");

  bootPromise = (async () => {
    const Dos = await loadLoader();

    const dos = Dos(canvas, {
      wdosboxUrl: WDOSBOX_URL,
      // Quiet the loader's verbose console chatter; surface only failures.
      log: () => {},
      onerror: (msg) => console.warn("[dosbox]", msg),
    });

    // `.ready((fs, main) => …)` fires once the wasm is instantiated. We
    // populate C: (the FS root, auto-mounted by js-dos' default conf)
    // before calling main() — anything written here is on the disk the
    // moment DOS boots. Extra args passed to main() are appended after
    // the conf's `mount c .` + `c:`, so `-c "<run>"` executes the program
    // right after landing on C:\>.
    const ci = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("dosbox: wasm runtime never initialized")),
        30_000,
      );
      dos.ready(async (fs, main) => {
        try {
          let args = [];
          if (program && "zipUrl" in program) {
            await fs.extract(program.zipUrl);
          } else if (program && "bytes" in program) {
            fs.createFile("C:/" + program.name, program.bytes);
            if (program.run) args = ["-c", program.run];
          }
          clearTimeout(timer);
          // main() returns a promise resolving to the command interface.
          Promise.resolve(main(args)).then(resolve, reject);
        } catch (e) {
          clearTimeout(timer);
          reject(e);
        }
      });
    });

    instance = { dos, ci, canvas };
    return instance;
  })().catch((err) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Tear the emulator down so a later bootEngine() starts fresh. js-dos
// exposes `exit()` on the command interface; fall back to best-effort
// cleanup if it's absent.
export function shutdownEngine() {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;
  try {
    inst.ci?.exit?.();
  } catch (e) {
    console.warn("[dosbox] exit:", e);
  }
}
