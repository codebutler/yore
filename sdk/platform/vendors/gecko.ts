// platform/vendors/gecko.ts — renderer-owned Gecko capability.
//
// createGeckoEngine(canvas) → GeckoEngine: boot (ensureDisc + tcpTransport),
// load/reload, resize, location/title polling, dispose. Apps select the
// semantic EngineSurface kind; they never see this factory or a native host.

import { bootGecko, type GeckoInstance } from "./gecko-boot.ts";
import {
  classifyLocationChange,
  classifyLocationSample,
  createPollState,
  EVAL_LOCATION,
  EVAL_TITLE,
  noteLoadSettled,
  noteLoadStarted,
  noteTitle,
  type LocationChangeKind,
} from "./gecko-poller.ts";
import { fromEngineUrl, toEngineUrl, type ReverseUrl } from "./gecko-url.ts";
import {
  dbg,
  reverseContextMenuInfo,
  engineToViewport,
  displayUrlFromEngine,
  type GeckoChromeActions,
  type GeckoContextMenuInfo,
  type GeckoPromptReq,
} from "./gecko-chrome.ts";
import { createPopupHost } from "./gecko-popup-host.ts";
import { connectGeckoTheme } from "../renderer/dom/gecko-theme.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "../engine-factories.ts";
import type { GeckoPickerRequest, GeckoSurfaceController } from "./gecko-contract.ts";

export {
  toEngineUrl,
  fromEngineUrl,
  parseDisplayUrl,
  yoreToEngineUrl,
  fileToEngineUrl,
} from "./gecko-url.ts";
export { GECKO_PKG } from "./gecko-boot.ts";

export interface GeckoEngineHandlers {
  onStatus?: (msg: string) => void;
  onOverlay?: (msg: string | null) => void;
  onLocation?: (info: ReverseUrl, kind: LocationChangeKind) => void;
  onTitle?: (title: string) => void;
  /** App policy: open a URL in a new host window. Unset → navigate in this engine. */
  onNewWindow?: (displayUrl: string) => void;
  readonly controller: GeckoSurfaceController;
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
  handlers: EngineSurfaceHandlers,
  controller: GeckoSurfaceController,
): EngineSurfaceEngine {
  const services: GeckoSurfaceController = controller;
  const geckoHandlers: GeckoEngineHandlers = {
    onStatus: handlers.onStatus,
    onOverlay: handlers.onOverlay,
    onLocation: handlers.onLocation,
    onTitle: handlers.onTitle,
    onNewWindow: handlers.onNewWindow,
    controller: services,
  };
  let engine: GeckoInstance | null = null;
  let startingEngine: GeckoInstance | null = null;
  let booting: Promise<GeckoInstance> | null = null;
  let disposed = false;
  const lifetime = new AbortController();
  let theme: ReturnType<typeof connectGeckoTheme> | null = null;
  let lastEngineUrl: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let viewport = { w: 1, h: 1 };
  const poll = createPollState();
  const popupHost = createPopupHost({
    canvas,
    engine: () => engine,
    keyboardHandler: services.keyboardHandler,
    // Native popup widgets temporarily resize the shared canvas backing store.
    // Input coordinates belong to our requested content viewport throughout.
    engineSize: () => viewport,
  });

  const status = (msg: string) => geckoHandlers.onStatus?.(msg);
  const overlay = (msg: string | null) => geckoHandlers.onOverlay?.(msg);
  const progress = (msg: string) => {
    status(msg);
    overlay(msg);
  };

  function zones(): string[] {
    const z = [...services.zones()];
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

  // A parked surface (a hidden tab) polls nothing. The engine itself keeps
  // running: the disc has no command to make its browser inactive yet (it
  // forces layout.testing.top-level-always-active), so a hidden tab that has
  // loaded a page still costs a live engine.
  let parked = false;

  function startPoll(): void {
    stopPoll();
    if (parked) return;
    pollTimer = setInterval(() => {
      void tickPoll();
    }, POLL_MS);
  }

  async function tickPoll(): Promise<void> {
    if (!engine || disposed) return;
    try {
      const before = poll.href;
      const revision = poll.revision;
      const href = await engine.evalChrome(EVAL_LOCATION);
      if (disposed) return;
      const kind = classifyLocationSample(poll, href, revision);
      dbg("location poll", { before, href, kind, loading: poll.loading });
      if (kind === "redirect" || kind === "navigate" || kind === "seed") {
        const info = fromEngineUrl(href, zones());
        geckoHandlers.onLocation?.(info, kind);
      }
      const titleRevision = poll.revision;
      const title = await engine.evalChrome(EVAL_TITLE);
      if (!disposed && titleRevision === poll.revision && noteTitle(poll, title))
        geckoHandlers.onTitle?.(title);
    } catch {
      // Engine may be mid-teardown; ignore.
    }
  }

  function boot(): Promise<GeckoInstance> {
    if (disposed) return Promise.reject(new Error("Gecko host is closed"));
    return (booting ??= (async () => {
      viewport = {
        w: Math.max(1, canvas.clientWidth || canvas.width || 1),
        h: Math.max(1, canvas.clientHeight || canvas.height || 1),
      };
      const g = await bootGecko({
        controller: services,
        canvas,
        onFrame: handlers.onFrame
          ? () => {
              if (disposed) return;
              dbg("frame commit", performance.now());
              handlers.onFrame?.();
            }
          : undefined,
        width: viewport.w,
        height: viewport.h,
        onProgress: progress,
        isDisposed: () => disposed,
        // Disc v4+: real location events. v3 ignores the option; poller remains.
        onLocationChange: (href) => {
          if (disposed) return;
          const before = poll.href;
          const kind = classifyLocationChange(poll, href);
          dbg("location callback", { before, href, kind, loading: poll.loading });
          if (kind === "redirect" || kind === "navigate" || kind === "seed") {
            geckoHandlers.onLocation?.(fromEngineUrl(href, zones()), kind);
          }
        },
        onPopups: (popups) => {
          // gecko.js already decodes the C++ protocol and owns these pixels.
          popupHost.sync(popups);
        },
        onNewWindow: (info) => {
          const display = displayUrlFromEngine(info.url, zones());
          dbg("onNewWindow", info.url, "→", display);
          if (geckoHandlers.onNewWindow) geckoHandlers.onNewWindow(display);
          else void navigate(info.url, "Loading…");
        },
        onPicker: (request, { signal }) =>
          services.onPicker?.(request as GeckoPickerRequest, signal) ?? Promise.resolve(null),
        onSave: (request, { signal }) =>
          services.onSave?.(request, signal) ?? Promise.resolve(null),
        onPrompt: (req) =>
          services.onPrompt?.(req as GeckoPromptReq, lifetime.signal) ??
          Promise.resolve({ ok: false }),
        onContextMenu: (raw) => {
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
              if (geckoHandlers.onNewWindow) geckoHandlers.onNewWindow(displayUrl);
              else {
                const engineUrl =
                  (displayUrl === info.linkUrl ? info.linkEngineUrl : undefined) || displayUrl;
                void navigate(engineUrl, "Loading…");
              }
            },
            saveUrl: (displayUrl, options) => {
              const url =
                (displayUrl === info.linkUrl ? info.linkEngineUrl : undefined) ||
                (displayUrl === info.imageUrl ? info.imageEngineUrl : undefined) ||
                (displayUrl === info.mediaUrl ? info.mediaEngineUrl : undefined) ||
                (displayUrl === info.pageUrl ? info.pageEngineUrl : undefined) ||
                displayUrl;
              dbg("save", url);
              void engine?.save(url, options).catch((error) => {
                if (!disposed) void services.onSaveError?.(String(error), lifetime.signal);
              });
            },
          };
          const w = Math.max(1, canvas.clientWidth || canvas.width || 1);
          const h = Math.max(1, canvas.clientHeight || canvas.height || 1);
          services.onContextMenu?.(
            {
              info,
              point: engineToViewport(info.x, info.y, canvas.getBoundingClientRect(), { w, h }),
            },
            actions,
          );
        },
      });
      startingEngine = g;
      try {
        if (disposed) throw new Error("Gecko host closed while starting");
        await g.init();
        if (!disposed && g.setTheme) {
          theme = connectGeckoTheme((value) => g.setTheme!(value));
          await theme.ready;
        }
      } catch (error) {
        theme?.dispose();
        theme = null;
        g.destroy();
        throw error;
      } finally {
        if (startingEngine === g) startingEngine = null;
      }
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
    // Keep the requested address even if first-use installation is cancelled.
    // Reload must be able to retry before an engine has successfully booted.
    lastEngineUrl = engineUrl;
    try {
      await services.warmGateway?.();
      if (disposed) return;
      const g = engine ?? (await boot());
      if (disposed) return;
      noteLoadStarted(poll);
      progress(label);
      await g.load(engineUrl);
      if (disposed) return;
      // An initial Necko load can land on an error page even though a retry
      // succeeds. Warm the gateway and reload once; the error alone does not
      // identify a DNS failure (0x804b0003 means NS_BINDING_REDIRECTED).
      try {
        const href = await g.evalChrome(EVAL_LOCATION);
        if (/about:neterror|about:certerror/i.test(href)) {
          console.warn("[gecko] neterror after load — retrying once:", href.slice(0, 80));
          await services.warmGateway?.();
          if (disposed) return;
          await g.load(engineUrl);
        }
      } catch {
        /* evalChrome can fail mid-teardown */
      }
      // firstPaint waits for compositor presents (≥2). Under software GL
      // (SwiftShader / CI) those can land many seconds after load stop — or
      // stall. Don't leave the overlay up forever: race a generous timeout
      // so a successfully loaded document still uncovers.
      let paintTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          g.firstPaint ?? Promise.resolve(),
          new Promise<void>((resolve) => {
            paintTimeout = setTimeout(resolve, 30_000);
          }),
        ]);
      } catch {
        /* ignore */
      } finally {
        clearTimeout(paintTimeout);
      }
      if (disposed) return;
      noteLoadSettled(poll);
      // Seed poller from the URL we asked for (evalChrome may lag).
      classifyLocationChange(poll, engineUrl);
      status("Done");
      overlay(null);
      // Re-emit title so the host chrome can replace a "Loading…" status label.
      if (poll.title) geckoHandlers.onTitle?.(poll.title);
    } catch (err) {
      booting = null;
      if (disposed) return;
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
      dbg("history back request", { href: poll.href });
      await g.evalChrome('history.back(); ""');
      dbg("history back dispatched", { href: poll.href });
      await tickPoll();
    },
    async forward() {
      const g = engine;
      if (!g || disposed) return;
      dbg("history forward request", { href: poll.href });
      await g.evalChrome('history.forward(); ""');
      dbg("history forward dispatched", { href: poll.href });
      await tickPoll();
    },
    park() {
      if (parked) return;
      parked = true;
      dbg("park: poll stopped");
      stopPoll();
    },
    unpark() {
      if (!parked) return;
      parked = false;
      dbg("unpark: poll resumed");
      if (!engine || disposed) return;
      startPoll();
      // Catch up on a navigation or title change made while hidden.
      void tickPoll();
    },
    async resize(width, height) {
      if (!engine || disposed) return;
      if (width > 0 && height > 0) {
        viewport = { w: width, h: height };
        await engine.resize(width, height);
        const wrap = canvas.parentElement;
        if (wrap?.dataset.libxulGlwrap === "1") {
          Object.assign(wrap.style, {
            position: "absolute",
            inset: "0",
            width: "100%",
            height: "100%",
            display: "block",
            lineHeight: "0",
          });
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      theme?.dispose();
      theme = null;
      stopPoll();
      popupHost.destroy();
      startingEngine?.destroy();
      startingEngine = null;
      engine?.destroy();
      engine = null;
      booting = null;
    },
  };
}
