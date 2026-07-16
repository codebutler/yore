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
// write-through). The tracking/suppression machinery is the shared
// js/wasm-fs bridge (#201); each boot creates a fresh one on the live
// FS, exposed as `instance.bridge`. DOSBox reads/writes stay synchronous
// against the in-memory FS; index.js mirrors mutations out to the async
// VFS via js/wasm-fs's createVfsMirror.
//
// The loader is a classic (non-module) script, like the DOOM glue, so we
// inject it via a <script> tag and read `window.Dos` once it's parsed.
// The build is single-threaded (no SharedArrayBuffer), so it runs fine
// under the page's COOP/COEP cross-origin isolation.
//
// DOM-typed driver (js/apps/dosbox/engine.ts): checked with the real `dom`
// lib by tsconfig.drivers.json (whose `files` list also exempts it from the
// no-DOM gate), zero `any` — see .claude/rules/gui-apps.md's ".hostEl() host
// + driver" seam. dosbox-window.ts imports this module's real exported
// types (`FsBridge`) instead of redeclaring them locally. The js-dos UMD
// loader itself stays an untyped vendored blackbox — its surface is
// described here with small structural interfaces, not `any`.

import { createFsBridge } from "../../wasm-fs/index.ts";
import type { EmscriptenFS } from "../../emscripten-types.ts";

const LOADER_URL = "vendor/dosbox/js-dos.js";
const WDOSBOX_URL = "vendor/dosbox/wdosbox.js"; // js-dos derives wdosbox.wasm from this

// Fixed emscripten/DOSBox virtual dirs at the C: (FS root) — never user data.
const SYS_DIRS = new Set(["tmp", "home", "dev", "proc"]);

// ── js-dos 6.22's untyped UMD surface, described structurally ──────────────

interface DosFsApi {
  fs: EmscriptenFS;
  extract(zipUrl: string): Promise<void>;
  createFile(path: string, bytes: Uint8Array): void;
}
interface DosCommandInterface {
  shell?(cmd: string): void;
  exit?(): void;
}
interface DosInstance {
  ready(cb: (fs: DosFsApi, main: (args: string[]) => Promise<DosCommandInterface>) => void): void;
}
interface DosOptions {
  wdosboxUrl: string;
  log?: () => void;
  onerror?: (msg: string) => void;
}
type DosFactory = (canvas: HTMLCanvasElement, options: DosOptions) => DosInstance;

interface DosWindowGlobals {
  Dos?: DosFactory;
}

let loaderPromise: Promise<DosFactory> | null = null; // in-flight / resolved <script> load of js-dos.js

// The synchronous FS bridge createVfsMirror (and the driver's late-bound
// delegate) drives against.
export interface FsBridge {
  installTracking(
    onChange: (c: {
      kind: string;
      path?: string | null;
      from?: string | null;
      to?: string | null;
    }) => void,
  ): void;
  readFile(rel: string): Uint8Array | null;
  writeFile(rel: string, bytes: Uint8Array): void;
  mkdir(rel: string): void;
  removePath(rel: string): void;
  dirExists(rel: string): boolean;
}

export interface EngineInstance {
  dos: DosInstance;
  ci: DosCommandInterface;
  canvas: HTMLCanvasElement;
  emFs: EmscriptenFS | null;
  bridge: FsBridge | null;
}

let instance: EngineInstance | null = null; // { dos, ci, canvas, emFs, bridge } once booted
let bootPromise: Promise<EngineInstance> | null = null; // in-flight boot, dedup'd across callers

// Load the js-dos UMD loader once per session. Resolves with window.Dos.
function loadLoader(): Promise<DosFactory> {
  const w = window as unknown as DosWindowGlobals;
  if (w.Dos) return Promise.resolve(w.Dos);
  if (loaderPromise) return loaderPromise;
  loaderPromise = new Promise<DosFactory>((resolve, reject) => {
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

export function getInstance(): EngineInstance | null {
  return instance;
}

/**
 * A program to load onto C: before DOSBox starts.
 *   { bytes, name, run }  → write `bytes` to C:\<name>, then run `run`.
 *   { zipUrl }            → extract a zip (object URL) onto C:, land at C:\>.
 *
 * A persistent mount populates C: from a folder and mirrors writes back.
 *   { files: [{ path, bytes }], onChange? }
 */
export type DosProgram = { bytes: Uint8Array; name: string; run?: string } | { zipUrl: string };
export interface DosMount {
  files: { path: string; bytes: Uint8Array }[];
  onChange?: (c: {
    kind: string;
    path?: string | null;
    from?: string | null;
    to?: string | null;
  }) => void;
}

export interface BootEngineOptions {
  canvas?: HTMLCanvasElement;
  program?: DosProgram | null;
  mount?: DosMount | null;
}

// Boot DOSBox onto `canvas`. Pass `program` for a transient single-file /
// zip boot, or `mount` for a persistent folder-backed C: with write-through.
// Dedup'd: concurrent callers share one boot.
export async function bootEngine({
  canvas,
  program = null,
  mount = null,
}: BootEngineOptions = {}): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;

  bootPromise = (async () => {
    const Dos = await loadLoader();

    const dos = Dos(bootCanvas, {
      wdosboxUrl: WDOSBOX_URL,
      // Quiet the loader's verbose console chatter; surface only failures.
      log: () => {},
      onerror: (msg: string) => console.warn("[dosbox]", msg),
    });

    let emFs: EmscriptenFS | null = null;
    let bridge: FsBridge | null = null;
    // `.ready((fs, main) => …)` fires once the wasm is instantiated. We
    // populate C: (the FS root, auto-mounted by js-dos' default conf)
    // before calling main() — anything written here is on the disk the
    // moment DOS boots. Extra args passed to main() are appended after
    // the conf's `mount c .` + `c:`, so `-c "<run>"` executes a program
    // right after landing on C:\>.
    const ci = await new Promise<DosCommandInterface>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("dosbox: wasm runtime never initialized")),
        30_000,
      );
      dos.ready(async (fs, main) => {
        try {
          emFs = fs.fs;
          bridge = createFsBridge(emFs, { sysDirs: SYS_DIRS });
          let args: string[] = [];
          if (program && "zipUrl" in program) {
            await fs.extract(program.zipUrl);
          } else if (program && "bytes" in program) {
            fs.createFile("C:/" + program.name, program.bytes);
            if (program.run) args = ["-c", program.run];
          } else if (mount) {
            for (const f of mount.files) fs.createFile("C:/" + f.path, f.bytes);
            // Register the change mirror AFTER seeding so our own initial
            // writes aren't echoed back to the VFS.
            if (mount.onChange) bridge.installTracking(mount.onChange);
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

    instance = { dos, ci, canvas: bootCanvas, emFs, bridge };
    return instance;
  })().catch((err: unknown) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Ask DOSBox to drop its mounted-drive directory cache so externally added
// files become visible to DIR/open. Queued via the js-dos shell-input seam,
// so it runs at the next C:\> prompt (immediately if the shell is idle;
// deferred until a running program exits otherwise).
export function rescanDrive(): void {
  try {
    instance?.ci?.shell?.("rescan");
  } catch (e) {
    console.warn("[dosbox] rescan:", e);
  }
}

// Tear the emulator down so a later bootEngine() starts fresh. js-dos
// exposes `exit()` on the command interface; fall back to best-effort
// cleanup if it's absent.
export function shutdownEngine(): void {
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
