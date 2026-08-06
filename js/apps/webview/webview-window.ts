// WebView DOM driver — owns the engine <canvas> and the gecko.js embedding API.
// The view (view.ts) stays DOM-free and hands this module its one host element
// through `.hostEl()`; everything below the cast is real DOM, per the
// `.hostEl()` + `<name>-window.ts` seam in .claude/rules/gui-apps.md.
//
// Registered in tsconfig.drivers.json (real `dom` lib, strict, zero `any`) —
// NOT in tsconfig.nodom.json.
//
// ── How the engine gets here ────────────────────────────────────────────────
// gecko.js (codebutler/firefox-wasm) ships TWO artifacts:
//   • the ESM bundle  — inlines the emscripten glue, the pthread worker, and
//     gecko.data (the minimal GRE), so none of those are served separately;
//   • gecko.wasm      — ~245 MB raw, smaller as gecko.wasm.zst (RELEASE), and
//     the ONLY file the embedder serves.
// Both are far too big for the base load, so they ride a disc package: one
// fetch+verify+mount, offline afterwards (.claude/rules/disc-packages.md). The
// bundle is imported straight off the mount as an object URL rather than being
// vendored in-repo, because it carries gecko.data inline (tens of MB of base64).
//
// The engine itself runs on emscripten pthreads (the page side only Atomics-
// polls a command struct), so the desktop main thread is never blocked — the
// .claude/rules/workers.md requirement is satisfied by the library's own
// design. pthreads need SharedArrayBuffer, which pc already has: the desktop
// runs cross-origin isolated (COOP same-origin + COEP require-corp).

import { ensureDisc } from "../../packages/install.ts";
import { readBlob, readURL } from "../../vfs/index.ts";

/** Disc package holding the gecko.js bundle + the engine wasm. */
const GECKO_PKG = "gecko";

/**
 * firefox-wasm's own default rendering path: GPU WebRender presenting through a
 * WebGL2 context on the canvas. (The library also has a software-composited
 * mode — it is NOT used here; this mirrors the upstream demo's GECKO_GPU=1
 * option set exactly.)
 */
const GPU_ENV: Record<string, string> = {
  GECKO_GPU: "1",
  GECKO_GL_PASSTHROUGH: "1",
  GECKO_WR_DIRECT: "1",
  GECKO_APZ: "1",
};

// Structural view of the gecko.js seam (the bundle is plain JS loaded at
// runtime, so there are no types to import — see the drivers rule: type a .js
// seam with a small interface at the import site rather than `any`).
interface GeckoOptions {
  canvas: HTMLCanvasElement;
  wasm: { url: string; compressed?: boolean };
  width?: number;
  height?: number;
  env?: Record<string, string>;
  forwardInput?: boolean;
  print?: (s: string) => void;
  printErr?: (s: string) => void;
}
interface GeckoInstance {
  init(): Promise<void>;
  load(url: string): Promise<void>;
  resize(width: number, height: number): Promise<void>;
  destroy(): void;
}
interface GeckoExports {
  Gecko: new (opts: GeckoOptions) => GeckoInstance;
}

/** disc.json, written by scripts/build-gecko-iso-package.mjs — says which wasm
 *  variant the disc carries (a RELEASE build ships zstd, a debug build raw). */
interface DiscManifest {
  wasm: string;
  compressed: boolean;
}

export interface WebViewDriver {
  /** Render an HTML string — no network, the engine parses it from a data: URL. */
  loadHtml(html: string): Promise<void>;
  /** Navigate to a URL. Only data:/file: work without a WISP proxy configured. */
  loadUrl(url: string): Promise<void>;
  dispose(): void;
}

export interface WebViewDriverOpts {
  /** Terse state for the statusbar. */
  onStatus: (msg: string) => void;
  /** Message shown over the blank surface; null once the engine has painted. */
  onOverlay: (msg: string | null) => void;
}

export function createWebViewDriver(
  hostEl: unknown,
  { onStatus, onOverlay }: WebViewDriverOpts,
): WebViewDriver {
  // The one cast at the driver boundary; real DOM types from here on.
  const host = hostEl as HTMLElement;

  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  host.appendChild(canvas);

  let engine: GeckoInstance | null = null;
  let booting: Promise<GeckoInstance> | null = null;
  let disposed = false;

  // Track the host box so the engine reflows with the window. gecko.js's
  // resize() is safe to call repeatedly; it re-lays-out and recomposites.
  const ro = new ResizeObserver(() => {
    if (!engine || disposed) return;
    const { clientWidth: w, clientHeight: h } = host;
    if (w > 0 && h > 0) void engine.resize(w, h);
  });
  ro.observe(host);

  /**
   * Install (first run) + mount the engine disc, load the bundle off it, and
   * bring the engine up. Cached in `booting` so concurrent loads share one boot
   * — this is the multi-minute path on a cold install.
   */
  /** Report to the statusbar and the on-surface overlay together. */
  function progress(msg: string): void {
    onStatus(msg);
    onOverlay(msg);
  }

  function boot(): Promise<GeckoInstance> {
    return (booting ??= (async () => {
      progress("Installing engine…");
      // Runs the Setup wizard on first use; instant on later launches. Throws
      // CancelError if the user backs out, and (until the catalog row exists)
      // an unknown-package error — both surface through load()'s catch.
      const mount = await ensureDisc(GECKO_PKG);

      progress("Loading engine…");
      // The VFS owns these object URLs. The bundle is imported as a module; the
      // wasm URL is handed to gecko.js, which fetches it itself (its
      // instantiateStreaming falls back to a buffer fetch when the response
      // isn't application/wasm, which is the case for an object URL).
      const disc = JSON.parse(await (await readBlob(`${mount}/disc.json`)).text()) as DiscManifest;
      const bundleUrl = await readURL(`${mount}/gecko.js`);
      const wasmUrl = await readURL(`${mount}/${disc.wasm}`);
      const mod = (await import(bundleUrl)) as GeckoExports;
      if (disposed) throw new Error("WebView closed while the engine was loading");

      progress("Starting engine…");
      const g = new mod.Gecko({
        canvas,
        wasm: { url: wasmUrl, compressed: disc.compressed },
        width: Math.max(1, host.clientWidth),
        height: Math.max(1, host.clientHeight),
        env: GPU_ENV,
        forwardInput: true,
        print: (s) => console.log("[gecko]", s),
        printErr: (s) => console.warn("[gecko]", s),
      });
      await g.init();
      if (disposed) {
        g.destroy();
        throw new Error("WebView closed while the engine was starting");
      }
      engine = g;
      return g;
    })());
  }

  async function navigate(url: string, label: string): Promise<void> {
    try {
      const g = engine ?? (await boot());
      progress(label);
      await g.load(url);
      onStatus("Done");
      // Uncover the surface. KNOWN GAP: load() resolving means the DOCUMENT
      // finished loading, not that a frame reached the canvas. In GPU mode
      // WebRender presents autonomously off the refresh driver, and gecko.js
      // exposes no first-present callback to wait on — so on the very first
      // load the window can sit blank for as long as the compositor takes to
      // bring its device up. That is ~4.5s under software GL (measured:
      // "RenderThread::InitDeviceTask is slow: 4412"), and much less on real
      // hardware. Deliberately NOT patched over with a settle timer here; the
      // fix belongs in gecko.js, which is the only layer that can see the
      // first present.
      onOverlay(null);
    } catch (err) {
      // A failed boot must not poison the driver: clear the cached promise so a
      // later load retries (e.g. the user cancelled the install wizard).
      booting = null;
      const msg = err instanceof Error ? err.message : String(err);
      onStatus(`Error: ${msg}`);
      // Keep it on the surface too: the statusbar line alone is easy to miss,
      // and an unexplained blank window is the thing we're avoiding.
      onOverlay(`Error: ${msg}`);
      console.error("[webview]", err);
      // Report it to the caller as well. The scripting verbs (manifest
      // `verbs:`) are driven by automation that has no way to read the
      // statusbar — resolving successfully after rendering nothing would let a
      // cancelled install or a failed load pass as a completed navigation.
      throw err;
    }
  }

  return {
    loadHtml: (html) => navigate("data:text/html," + encodeURIComponent(html), "Rendering…"),
    loadUrl: (url) => navigate(url, "Loading…"),
    dispose() {
      disposed = true;
      ro.disconnect();
      engine?.destroy();
      engine = null;
      booting = null;
    },
  };
}
