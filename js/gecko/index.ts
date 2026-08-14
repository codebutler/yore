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
import {
  dbg,
  decodePopupProtocol,
  reverseContextMenuInfo,
  showContextMenu,
  displayUrlFromEngine,
  handlePrompt,
  type GeckoChromeActions,
  type GeckoContextMenuInfo,
  type GeckoPromptReq,
} from "./chrome.ts";
import { createPopupHost } from "./popup-host.ts";

export {
  toEngineUrl,
  fromEngineUrl,
  parseDisplayUrl,
  yoreToEngineUrl,
  fileToEngineUrl,
} from "./url.ts";
export { createTcpTransport } from "./transport.ts";
export { GECKO_PKG } from "./boot.ts";

/** Bring up gateway :80 + resolve local.<zone> before the first Necko dial. */
async function warmGateway(): Promise<void> {
  try {
    const { ensureGuestServices } = await import("../guest-services.ts");
    await ensureGuestServices();
  } catch {
    /* best-effort */
  }
  try {
    const vnet = await import("../vnet/index.ts");
    if (!vnet.isEnabled()) await vnet.enable({ persist: false });
    const zone = listProxyDnsZones()[0] || "yore.internal";
    await vnet.hostResolve(`local.${zone}`);
  } catch {
    /* best-effort — first load may still race and retry */
  }
}

export interface GeckoEngineHandlers {
  onStatus?: (msg: string) => void;
  onOverlay?: (msg: string | null) => void;
  onLocation?: (info: ReverseUrl, kind: LocationChangeKind) => void;
  onTitle?: (title: string) => void;
  /** App policy: open a URL in a new host window. Unset → navigate in this engine. */
  onNewWindow?: (displayUrl: string) => void;
  /** Optional opaque dialog parent (yore-window). */
  parent?: unknown;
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
  /** Session history back inside the engine (content `history.back()`). */
  back(): Promise<void>;
  /** Session history forward inside the engine. */
  forward(): Promise<void>;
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
  const popupHost = createPopupHost({
    canvas,
    engine: () => engine,
    engineSize: () => ({
      w: Math.max(1, canvas.width || canvas.clientWidth || 1),
      h: Math.max(1, canvas.height || canvas.clientHeight || 1),
    }),
  });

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
        // Disc v4+: real location events. v3 ignores the option; poller remains.
        onLocationChange: (href) => {
          const kind = classifyLocationChange(poll, href);
          if (kind === "redirect" || kind === "navigate" || kind === "seed") {
            handlers.onLocation?.(fromEngineUrl(href, zones()), kind);
          }
        },
        onPopups: (popups) => {
          // The embedder protocol is a packed binary buffer (chrome.ts's
          // g_cmd->result layout), not an array of popup objects — it must
          // go through decodePopupProtocol before popupHost sees it.
          popupHost.sync(decodePopupProtocol(popups as ArrayBuffer | Uint8Array | null));
        },
        onNewWindow: (info) => {
          const display = displayUrlFromEngine(info.url, zones());
          dbg("onNewWindow", info.url, "→", display);
          if (handlers.onNewWindow) handlers.onNewWindow(display);
          else void navigate(info.url, "Loading…");
        },
        onPrompt: (req) => handlePrompt(req as GeckoPromptReq, handlers.parent),
        onContextMenu: (raw) => {
          console.log("[gecko-chrome] FIRED", raw);
          const info = reverseContextMenuInfo(raw as GeckoContextMenuInfo, zones());
          dbg("onContextMenu", info.flags, info.pageUrl, info.linkUrl);
          const actions: GeckoChromeActions = {
            back: () => {
              void (async () => {
                if (!engine || disposed) return;
                await engine.evalChrome('history.back(); ""');
                await tickPoll();
              })();
            },
            forward: () => {
              void (async () => {
                if (!engine || disposed) return;
                await engine.evalChrome('history.forward(); ""');
                await tickPoll();
              })();
            },
            reload: () => {
              if (lastEngineUrl) void navigate(lastEngineUrl, "Reloading…");
            },
            selectAll: () => {
              void engine?.evalChrome('document.execCommand("selectAll"); ""');
            },
            copyText: (text) => {
              void navigator.clipboard?.writeText(text).catch(() => {});
            },
            cut: () => {
              void engine?.evalChrome('document.execCommand("cut"); ""');
            },
            paste: () => {
              void (async () => {
                try {
                  const text = navigator.clipboard?.readText
                    ? await navigator.clipboard.readText()
                    : "";
                  if (text) {
                    const q = JSON.stringify(text);
                    await engine?.evalChrome(
                      `(function(){var t=${q};var s=document.getSelection();if(!s||!s.rangeCount)return"";var r=s.getRangeAt(0);r.deleteContents();r.insertNode(document.createTextNode(t));return""})()`,
                    );
                  }
                } catch {
                  /* clipboard denied */
                }
              })();
            },
            navigate: (displayUrl) => {
              const engineUrl =
                (displayUrl === info.linkUrl ? info.linkEngineUrl : undefined) ||
                (displayUrl === info.imageUrl ? info.imageEngineUrl : undefined) ||
                (displayUrl === info.mediaUrl ? info.mediaEngineUrl : undefined) ||
                (displayUrl === info.pageUrl ? info.pageEngineUrl : undefined) ||
                displayUrl;
              void navigate(engineUrl, "Loading…");
            },
            newWindow: (displayUrl) => {
              if (handlers.onNewWindow) handlers.onNewWindow(displayUrl);
              else {
                const engineUrl =
                  (displayUrl === info.linkUrl ? info.linkEngineUrl : undefined) || displayUrl;
                void navigate(engineUrl, "Loading…");
              }
            },
            saveUrl: (displayUrl) => {
              dbg("saveUrl (no picker yet)", displayUrl);
            },
          };
          const w = Math.max(1, canvas.clientWidth || canvas.width || 1);
          const h = Math.max(1, canvas.clientHeight || canvas.height || 1);
          showContextMenu(info, canvas, actions, { w, h });
        },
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
      await warmGateway();
      const g = engine ?? (await boot());
      noteLoadStarted(poll);
      progress(label);
      lastEngineUrl = engineUrl;
      await g.load(engineUrl);
      // First Necko dial sometimes races DNS (0x804b0003 UNKNOWN_HOST) and
      // lands on about:neterror even though a retry succeeds. Detect and reload once.
      try {
        const href = await g.evalChrome(EVAL_LOCATION);
        if (/about:neterror|about:certerror/i.test(href)) {
          console.warn("[gecko] neterror after load — retrying once:", href.slice(0, 80));
          await warmGateway();
          await g.load(engineUrl);
        }
      } catch {
        /* evalChrome can fail mid-teardown */
      }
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
    async back() {
      const g = engine;
      if (!g || disposed) return;
      await g.evalChrome('history.back(); ""');
      await tickPoll();
    },
    async forward() {
      const g = engine;
      if (!g || disposed) return;
      await g.evalChrome('history.forward(); ""');
      await tickPoll();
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
      popupHost.destroy();
      engine?.destroy();
      engine = null;
      booting = null;
    },
  };
}
