// gecko/boot.ts — install the gecko disc, load the bundle, construct a Gecko
// instance with Module.tcpTransport wired to vnet hostConnect.
//
// DOM-typed driver (canvas + dynamic import of the disc bundle). Listed in
// tsconfig.drivers.json. The toolkit WebView widget (and Surf) call
// createGeckoEngine() from index.ts, which owns park/poll/dispose on top.

import { ensureDisc } from "../packages/install.ts";
import { readBlob, readURL } from "../vfs/index.ts";
import { createTcpTransport } from "./transport.ts";

/** Disc package holding the gecko.js bundle + the engine wasm. */
export const GECKO_PKG = "gecko";

/**
 * firefox-wasm's default rendering path: GPU WebRender through WebGL2.
 * Mirrors the upstream demo's GECKO_GPU=1 option set.
 */
const GPU_ENV: Record<string, string> = {
  GECKO_GPU: "1",
  GECKO_GL_PASSTHROUGH: "1",
  GECKO_WR_DIRECT: "1",
  GECKO_APZ: "1",
};

/**
 * Engine env plus opt-in present tracing.
 * `localStorage["yore.gecko.presentDebug"]="1"` (or the legacy
 * `yore.webview.presentDebug`) makes gecko.js log every compositor present.
 */
export function engineEnv(): Record<string, string> {
  const env = { ...GPU_ENV };
  try {
    const ls = localStorage;
    if (ls["yore.gecko.presentDebug"] === "1" || ls["yore.webview.presentDebug"] === "1") {
      env.GECKO_PRESENT_DEBUG = "1";
    }
  } catch {
    // localStorage can throw in a partitioned/blocked context; tracing is optional.
  }
  return env;
}

/** Structural view of the gecko.js seam (plain JS bundle, no types to import). */
export interface GeckoOptions {
  canvas: HTMLCanvasElement;
  wasm: { url: string; compressed?: boolean };
  width?: number;
  height?: number;
  env?: Record<string, string>;
  forwardInput?: boolean;
  wispUrl?: string;
  tcpTransport?: ReturnType<typeof createTcpTransport>;
  /** Optional — disc v4+ reports top-level location changes (kills poller later). */
  onLocationChange?: (url: string) => void;
  /** Optional — disc v5+ fires on content contextmenu (host shows a Yore menu). */
  onContextMenu?: (info: unknown) => void;
  onPopups?: (popups: unknown) => void;
  onNewWindow?: (info: { url: string; features?: string }) => void;
  onPrompt?: (req: unknown) => Promise<unknown>;
  print?: (s: string) => void;
  printErr?: (s: string) => void;
}

export interface GeckoInstance {
  init(): Promise<void>;
  load(url: string): Promise<void>;
  resize(width: number, height: number): Promise<void>;
  destroy(): void;
  evalChrome(js: string): Promise<string>;
  /** Optional: absent on discs built before firstPaint landed. */
  firstPaint?: Promise<void>;
  rollup?: () => Promise<void>;
  sendMouse?: (opts: {
    evType: number;
    x: number;
    y: number;
    button?: number;
    buttons?: number;
    modifiers?: number;
    clickCount?: number;
  }) => Promise<void>;
  sendWheel?: (opts: {
    x: number;
    y: number;
    deltaX: number;
    deltaY: number;
    modifiers?: number;
  }) => Promise<void>;
}

interface GeckoExports {
  Gecko: new (opts: GeckoOptions) => GeckoInstance;
}

/** disc.json from scripts/build-gecko-iso-package.mjs */
interface DiscManifest {
  wasm: string;
  compressed: boolean;
}

export interface BootProgress {
  (msg: string): void;
}

export interface BootOpts {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  onProgress?: BootProgress;
  /** Abort check — throw if the host closed mid-boot. */
  isDisposed?: () => boolean;
  onLocationChange?: (url: string) => void;
  onContextMenu?: (info: unknown) => void;
  onPopups?: (popups: unknown) => void;
  onNewWindow?: (info: { url: string; features?: string }) => void;
  onPrompt?: (req: unknown) => Promise<unknown>;
}

/**
 * ensureDisc → import bundle → new Gecko({ tcpTransport }). Does not call
 * init(); the caller awaits that so it can race against dispose.
 */
export async function bootGecko(opts: BootOpts): Promise<GeckoInstance> {
  const progress = opts.onProgress ?? (() => {});
  const disposed = opts.isDisposed ?? (() => false);

  progress("Installing engine…");
  const mount = await ensureDisc(GECKO_PKG);
  if (disposed()) throw new Error("Gecko host closed while installing");

  progress("Loading engine…");
  const disc = JSON.parse(await (await readBlob(`${mount}/disc.json`)).text()) as DiscManifest;
  const bundleUrl = await readURL(`${mount}/gecko.js`);
  const wasmUrl = await readURL(`${mount}/${disc.wasm}`);
  const mod = (await import(/* @vite-ignore */ bundleUrl)) as GeckoExports;
  if (disposed()) throw new Error("Gecko host closed while loading");

  progress("Starting engine…");
  console.log(
    "[gecko] boot callbacks",
    "onContextMenu",
    typeof opts.onContextMenu,
    "onPopups",
    typeof opts.onPopups,
    "onNewWindow",
    typeof opts.onNewWindow,
  );
  const g = new mod.Gecko({
    canvas: opts.canvas,
    wasm: { url: wasmUrl, compressed: disc.compressed },
    width: Math.max(1, opts.width),
    height: Math.max(1, opts.height),
    env: engineEnv(),
    forwardInput: true,
    tcpTransport: createTcpTransport(),
    onLocationChange: opts.onLocationChange,
    onContextMenu: opts.onContextMenu,
    onPopups: opts.onPopups,
    onNewWindow: opts.onNewWindow,
    onPrompt: opts.onPrompt,
    print: (s) => console.log("[gecko]", s),
    printErr: (s) => console.warn("[gecko]", s),
  });
  return g;
}
