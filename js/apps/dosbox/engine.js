// DOSBox engine wrapper — loads vendor/dosbox/js-dos.js (the js-dos 6.22
// UMD loader, which in turn pulls wdosbox.js + wdosbox.wasm) and binds the
// emulator to the cb-window's <canvas>.
//
// js-dos 6.22 exposes a global `Dos(canvas, options)` that resolves with
// `{ fs, main }`. Its built-in default config runs `mount c .` + `c:`, so
// `main([])` with no extracted files boots straight to a bare `C:\>`
// prompt on an (empty) virtual disk — exactly the plain DOS shell we want.
//
// FS access: the DosFS handed to ready() wraps the raw emscripten FS as
// `fs.fs` (full readdir/readFile/writeFile/stat). C: is the emscripten
// root `/` (the conf's `mount c .` resolves there regardless of chdir);
// the only non-user entries at root are the fixed virtual dirs in SYS_DIRS.
// That lets us (a) populate C: from a VFS folder before boot and (b) mirror
// changes back out via the build's FS.trackingDelegate (event-driven
// write-through — see index.js). DOSBox reads/writes stay synchronous
// against the in-memory FS; we only push mutations out to the async VFS.
//
// The loader is a classic (non-module) script, like the DOOM glue, so we
// inject it via a <script> tag and read `window.Dos` once it's parsed.
// The build is single-threaded (no SharedArrayBuffer), so it runs fine
// under the page's COOP/COEP cross-origin isolation.

const LOADER_URL = "vendor/dosbox/js-dos.js";
const WDOSBOX_URL = "vendor/dosbox/wdosbox.js"; // js-dos derives wdosbox.wasm from this

// Fixed emscripten/DOSBox virtual dirs at the C: (FS root) — never user data.
const SYS_DIRS = new Set(["tmp", "home", "dev", "proc"]);

let loaderPromise = null; // in-flight / resolved <script> load of js-dos.js
let instance = null; // { dos, ci, canvas, fs, emFs } once booted
let bootPromise = null; // in-flight boot, dedup'd across callers
let suppressTracking = false; // true while applying VFS→C: changes (no echo)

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

// Strip a trackingDelegate path ("/A.TXT", "./SUB/B.TXT") to a C:-relative
// path ("A.TXT", "SUB/B.TXT"). Returns "" for root.
function toRel(p) {
  let s = String(p || "");
  if (s.startsWith("./")) s = s.slice(2);
  else if (s.startsWith("/")) s = s.slice(1);
  return s;
}

// A path is user content (vs a system virtual dir) when its first segment
// isn't one of SYS_DIRS.
function isUserPath(rel) {
  if (!rel) return false;
  return !SYS_DIRS.has(rel.split("/")[0]);
}

/**
 * @typedef {{ kind: "write" | "delete", path: string }
 *   | { kind: "move", from: string | null, to: string | null }} FsChange
 *
 * A program to load onto C: before DOSBox starts.
 *   { bytes, name, run }  → write `bytes` to C:\<name>, then run `run`.
 *   { zipUrl }            → extract a zip (object URL) onto C:, land at C:\>.
 *
 * A persistent mount populates C: from a folder and mirrors writes back.
 *   { files: [{ path, bytes }], onChange? }
 * @typedef {{ bytes: Uint8Array, name: string, run?: string }
 *   | { zipUrl: string }} DosProgram
 * @typedef {{ files: { path: string, bytes: Uint8Array }[],
 *             onChange?: (c: FsChange) => void }} DosMount
 */

// Boot DOSBox onto `canvas`. Pass `program` for a transient single-file /
// zip boot, or `mount` for a persistent folder-backed C: with write-through.
// Dedup'd: concurrent callers share one boot.
/** @param {{ canvas?: HTMLCanvasElement, program?: DosProgram | null, mount?: DosMount | null }} [opts] */
export async function bootEngine({ canvas, program = null, mount = null } = {}) {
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

    let emFs = null;
    // `.ready((fs, main) => …)` fires once the wasm is instantiated. We
    // populate C: (the FS root, auto-mounted by js-dos' default conf)
    // before calling main() — anything written here is on the disk the
    // moment DOS boots. Extra args passed to main() are appended after
    // the conf's `mount c .` + `c:`, so `-c "<run>"` executes a program
    // right after landing on C:\>.
    const ci = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("dosbox: wasm runtime never initialized")),
        30_000,
      );
      dos.ready(async (fs, main) => {
        try {
          emFs = fs.fs;
          let args = [];
          if (program && "zipUrl" in program) {
            await fs.extract(program.zipUrl);
          } else if (program && "bytes" in program) {
            fs.createFile("C:/" + program.name, program.bytes);
            if (program.run) args = ["-c", program.run];
          } else if (mount) {
            for (const f of mount.files) fs.createFile("C:/" + f.path, f.bytes);
            // Register the change mirror AFTER seeding so our own initial
            // writes aren't echoed back to the VFS.
            if (mount.onChange) installTracking(emFs, mount.onChange);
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

    instance = { dos, ci, canvas, emFs };
    return instance;
  })().catch((err) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Wire the emscripten FS.trackingDelegate to forward user-path mutations.
function installTracking(emFs, onChange) {
  const emit = (c) => {
    if (suppressTracking) return; // change originated from the VFS side
    try {
      onChange(c);
    } catch (e) {
      console.warn("[dosbox] onChange:", e);
    }
  };
  const noop = () => {};
  emFs.trackingDelegate = {
    onOpenFile: noop,
    onCloseFile: noop,
    onSeekFile: noop,
    onReadFile: noop,
    willMovePath: noop,
    willDeletePath: noop,
    onWriteToFile: (p) => {
      const r = toRel(p);
      if (isUserPath(r)) emit({ kind: "write", path: r });
    },
    onMakeDirectory: noop, // dirs are created lazily on the VFS side via writes
    onDeletePath: (p) => {
      const r = toRel(p);
      if (isUserPath(r)) emit({ kind: "delete", path: r });
    },
    onMovePath: (a, b) => {
      const from = toRel(a);
      const to = toRel(b);
      emit({ kind: "move", from: isUserPath(from) ? from : null, to: isUserPath(to) ? to : null });
    },
  };
}

// Read one C:-relative file's current bytes from the live FS, or null if
// it's gone / unreadable. Synchronous (emscripten FS).
/** @returns {Uint8Array | null} */
export function readCFile(rel) {
  if (!instance?.emFs || !rel) return null;
  try {
    return instance.emFs.readFile("/" + rel);
  } catch {
    return null;
  }
}

// ── Inbound sync: VFS → live C: ─────────────────────────────────────
// Sync mutations applied to the live FS from VFS-side (Filer) changes.
// All run with the trackingDelegate suppressed so they don't echo back
// out as DOS writes. No-ops when no session is running.

/** Write bytes to C:\<rel>, creating parent dirs as needed. */
export function writeCFile(rel, bytes) {
  const emFs = instance?.emFs;
  if (!emFs || !rel) return;
  suppressTracking = true;
  try {
    mkdirParents(emFs, rel);
    emFs.writeFile("/" + rel, bytes);
  } catch (e) {
    console.warn("[dosbox] inbound write:", rel, e);
  } finally {
    suppressTracking = false;
  }
}

/** Ensure the directory C:\<rel> exists. */
export function mkdirC(rel) {
  const emFs = instance?.emFs;
  if (!emFs || !rel) return;
  suppressTracking = true;
  try {
    mkdirParents(emFs, rel + "/x"); // treat rel itself as a parent
  } catch (e) {
    console.warn("[dosbox] inbound mkdir:", rel, e);
  } finally {
    suppressTracking = false;
  }
}

/** Remove C:\<rel> (file or directory subtree). Missing paths are a no-op. */
export function removeCPath(rel) {
  const emFs = instance?.emFs;
  if (!emFs || !rel) return;
  suppressTracking = true;
  try {
    rmrf(emFs, "/" + rel);
  } catch (e) {
    console.warn("[dosbox] inbound remove:", rel, e);
  } finally {
    suppressTracking = false;
  }
}

// Ask DOSBox to drop its mounted-drive directory cache so externally added
// files become visible to DIR/open. Queued via the js-dos shell-input seam,
// so it runs at the next C:\> prompt (immediately if the shell is idle;
// deferred until a running program exits otherwise).
export function rescanDrive() {
  try {
    instance?.ci?.shell?.("rescan");
  } catch (e) {
    console.warn("[dosbox] rescan:", e);
  }
}

// mkdir -p for every parent segment of a C:-relative file path.
function mkdirParents(emFs, rel) {
  const parts = rel.split("/");
  parts.pop();
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    try {
      emFs.mkdir(cur);
    } catch {
      /* exists */
    }
  }
}

function rmrf(emFs, abs) {
  let st;
  try {
    st = emFs.stat(abs);
  } catch {
    return; // already gone
  }
  if (emFs.isDir(st.mode)) {
    for (const name of emFs.readdir(abs)) {
      if (name === "." || name === "..") continue;
      rmrf(emFs, abs + "/" + name);
    }
    emFs.rmdir(abs);
  } else {
    emFs.unlink(abs);
  }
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
