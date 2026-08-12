// js/gecko/ — cross-app Gecko engine service (hoisted like js/mail/, js/buddies/).
//
// createGeckoEngine(canvas) → GeckoEngine: boot (ensureDisc + tcpTransport),
// load/reload, resize, location/title polling, dispose. The toolkit WebView
// widget injects this factory so sdk/ never imports js/.

import { bootGecko, type GeckoInstance } from "./boot.ts";
import {
  classifyLocationChange,
  createPollState,
  EVAL_LOCATION,
  EVAL_TITLE,
  noteLoadSettled,
  noteLoadStarted,
  noteTitle,
  type LocationChangeKind,
} from "./poller.ts";
import { fromEngineUrl, toEngineUrl, type ReverseUrl } from "./url.ts";
import { listProxyDnsZones } from "../vnet/proxy/index.ts";

export {
  toEngineUrl,
  fromEngineUrl,
  parseDisplayUrl,
  yoreToEngineUrl,
  fileToEngineUrl,
} from "./url.ts";
export { createTcpTransport } from "./transport.ts";
export { GECKO_PKG } from "./boot.ts";

export interface GeckoEngineHandlers {
  onStatus?: (msg: string) => void;
  onOverlay?: (msg: string | null) => void;
  onLocation?: (info: ReverseUrl, kind: LocationChangeKind) => void;
  onTitle?: (title: string) => void;
}

export interface GeckoEngineLoadOpts {
  /** Display URL (yore:// / file:// / http(s)://). */
  url: string;
  /** Required for yore:// — Surf resolves hostname→pubkey first. */
  pubkey?: string | null;
  /** Proxy DNS zone; defaults to listProxyDnsZones()[0] || "yore.internal". */
  zone?: string;
}

export interface GeckoEngine {
  load(opts: GeckoEngineLoadOpts): Promise<void>;
  /** Re-load the last engine URL. */
  reload(): Promise<void>;
  resize(width: number, height: number): Promise<void>;
  /** Current engine href from the poller, if any. */
  location(): string | null;
  title(): string | null;
  dispose(): void;
}

const POLL_MS = 500;

/**
 * Create a Gecko engine bound to an already-mounted canvas. Boots lazily on
 * the first load(). The canvas must live in the page (shadow roots are fine —
 * gecko.js registers it in specialHTMLTargets).
 */
export function createGeckoEngine(
  canvas: HTMLCanvasElement,
  handlers: GeckoEngineHandlers = {},
): GeckoEngine {
  let engine: GeckoInstance | null = null;
  let booting: Promise<GeckoInstance> | null = null;
  let disposed = false;
  let lastEngineUrl: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const poll = createPollState();

  const status = (msg: string) => handlers.onStatus?.(msg);
  const overlay = (msg: string | null) => handlers.onOverlay?.(msg);
  const progress = (msg: string) => {
    status(msg);
    overlay(msg);
  };

  function zones(): string[] {
    const z = listProxyDnsZones();
    return z.length ? z : ["yore.internal"];
  }

  function defaultZone(): string {
    return zones()[0]!;
  }

  function stopPoll(): void {
    if (pollTimer != null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPoll(): void {
    stopPoll();
    pollTimer = setInterval(() => {
      void tickPoll();
    }, POLL_MS);
  }

  async function tickPoll(): Promise<void> {
    if (!engine || disposed) return;
    try {
      const href = await engine.evalChrome(EVAL_LOCATION);
      const kind = classifyLocationChange(poll, href);
      if (kind === "redirect" || kind === "navigate" || kind === "seed") {
        const info = fromEngineUrl(href, zones());
        handlers.onLocation?.(info, kind);
      }
      const title = await engine.evalChrome(EVAL_TITLE);
      if (noteTitle(poll, title)) handlers.onTitle?.(title);
    } catch {
      // Engine may be mid-teardown; ignore.
    }
  }

  function boot(): Promise<GeckoInstance> {
    return (booting ??= (async () => {
      const g = await bootGecko({
        canvas,
        width: Math.max(1, canvas.clientWidth || canvas.width || 1),
        height: Math.max(1, canvas.clientHeight || canvas.height || 1),
        onProgress: progress,
        isDisposed: () => disposed,
      });
      await g.init();
      if (disposed) {
        g.destroy();
        throw new Error("Gecko host closed while starting");
      }
      engine = g;
      startPoll();
      return g;
    })());
  }

  async function navigate(engineUrl: string, label: string): Promise<void> {
    try {
      const g = engine ?? (await boot());
      noteLoadStarted(poll);
      progress(label);
      lastEngineUrl = engineUrl;
      await g.load(engineUrl);
      // firstPaint waits for compositor presents (≥2). Under software GL
      // (SwiftShader / CI) those can land many seconds after load stop — or
      // stall. Don't leave the overlay up forever: race a generous timeout
      // so a successfully loaded document still uncovers.
      try {
        await Promise.race([
          g.firstPaint ?? Promise.resolve(),
          new Promise<void>((resolve) => setTimeout(resolve, 30_000)),
        ]);
      } catch {
        /* ignore */
      }
      noteLoadSettled(poll);
      // Seed poller from the URL we asked for (evalChrome may lag).
      classifyLocationChange(poll, engineUrl);
      status("Done");
      overlay(null);
      // Re-emit title so the host chrome can replace a "Loading…" status label.
      if (poll.title) handlers.onTitle?.(poll.title);
    } catch (err) {
      booting = null;
      noteLoadSettled(poll);
      const msg = err instanceof Error ? err.message : String(err);
      status(`Error: ${msg}`);
      overlay(`Error: ${msg}`);
      console.error("[gecko]", err);
      throw err;
    }
  }

  return {
    async load(opts) {
      const zone = opts.zone || defaultZone();
      const engineUrl = toEngineUrl(opts.url, { zone, pubkey: opts.pubkey });
      await navigate(engineUrl, "Loading…");
    },
    async reload() {
      if (!lastEngineUrl) return;
      await navigate(lastEngineUrl, "Reloading…");
    },
    async resize(width, height) {
      if (!engine || disposed) return;
      if (width > 0 && height > 0) await engine.resize(width, height);
    },
    location: () => poll.href,
    title: () => poll.title,
    dispose() {
      disposed = true;
      stopPoll();
      engine?.destroy();
      engine = null;
      booting = null;
    },
  };
}
