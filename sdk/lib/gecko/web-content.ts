// A WebView's page shown by Gecko (#1832): the web-content session the desktop
// offers for renderers with no web content of their own (Skia). One Gecko
// session per WebView, started on its first page; the sandbox rules are
// web-content-policy.ts.
//
// localStorage["yore.gecko.webContentDebug"]="1" traces each page and every
// report from the bridge as `[gecko-web]`.
import type { Canvas } from "../../gui/toolkit.ts";
import type {
  WebContentEvents,
  WebContentPage,
  WebContentSession,
} from "../../gui/internal/engine-sessions.ts";
import type { GeckoSurfaceController } from "../../platform/vendors/gecko-contract.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import { startGecko } from "./session.ts";
import {
  DRAIN_BRIDGE,
  HEED_BRIDGE,
  HUSH_BRIDGE,
  bridgeScript,
  bridged,
  documentUrl,
  formsAllowed,
  parseBridgeReports,
  postScript,
  sourcePlan,
} from "./web-content-policy.ts";

const POLL_MS = 150;

const dbg = (...args: unknown[]) => {
  if (readLocalStorage("yore.gecko.webContentDebug") === "1") console.log("[gecko-web]", ...args);
};

export interface GeckoWebContentLaunch {
  readonly signal: AbortSignal;
  readonly controller: GeckoSurfaceController;
  readonly popupLayer?: Canvas;
}

/** What an address shows: a URL the engine loads, or a refusal. Desktop
 *  `blob:`/`data:` addresses are read here and shown as documents. */
async function resolve(
  page: WebContentPage,
): Promise<{ readonly url: string } | { readonly refused: string }> {
  if ("document" in page) return { url: documentUrl(page.document, page.sandbox) };
  const plan = sourcePlan(page.url, page.sandbox);
  if (plan.type === "refuse") return { refused: plan.why };
  if (plan.type === "load") return { url: page.url };
  const response = await fetch(page.url);
  const type = response.headers.get("content-type") ?? "";
  if (!/^text\/(html|plain)/i.test(type) && !page.url.startsWith("data:text/"))
    return { refused: `Can't show ${type || "this content"} here.` };
  const text = await response.text();
  const html = /^text\/plain/i.test(type)
    ? `<pre>${text.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"))}</pre>`
    : text;
  return { url: documentUrl(html, page.sandbox) };
}

export async function startGeckoWebContent(
  canvas: Canvas,
  first: WebContentPage,
  events: WebContentEvents,
  launch: GeckoWebContentLaunch,
): Promise<WebContentSession> {
  let current = first;
  let generation = 0;
  /** Which one the engine was told to load: until then it has the page before. */
  let asked = 0;
  let disposed = false;
  const isDisposed = () => disposed;
  let parked = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let draining = false;

  const stopPoll = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const drain = async () => {
    if (draining || isDisposed()) return;
    draining = true;
    const mine = generation;
    try {
      const reports = parseBridgeReports(await gecko.evaluate(DRAIN_BRIDGE));
      if (mine !== generation) return;
      for (const report of reports) {
        if (isDisposed()) return;
        dbg("report", report.type);
        if (report.type === "link") events.link(report.href);
        else if (report.type === "form") events.form(report.verb, report.fields, report.action);
        else events.message(report.data);
      }
    } catch (error) {
      if (!isDisposed()) dbg("bridge drain failed", error);
    } finally {
      draining = false;
    }
  };
  const startPoll = () => {
    stopPoll();
    if (!parked && bridged(current.sandbox)) timer = setInterval(() => void drain(), POLL_MS);
  };

  /** `then` is run in the page after it. */
  const bridge = (then = '""') => {
    const page = current;
    // The page before may only arrive now: it goes nowhere and tells of nothing.
    const isBefore = asked !== generation;
    const script = isBefore
      ? `${bridgeScript(true)}; ${HUSH_BRIDGE}`
      : `${bridgeScript(formsAllowed(page.sandbox), bridged(page.sandbox))}; ${then}`;
    void starting
      .then((started) => started.evaluate(script))
      .then(() => {
        if (!isDisposed() && !isBefore && page === current) startPoll();
      })
      .catch((error: unknown) => {
        if (!isDisposed()) dbg("bridge install failed", error);
      });
  };

  const first_ = await resolve(first);
  if ("refused" in first_) throw new Error(first_.refused);
  dbg("start", first_.url.slice(0, 80));
  const starting = startGecko(
    canvas,
    { url: first_.url },
    {
      signal: launch.signal,
      controller: launch.controller,
      popupLayer: launch.popupLayer,
      status: () => {},
      overlay: (message) => {
        events.overlay(message);
      },
      title: () => {},
      // The new document is there and still loads: its links are pressed already.
      location: (_url, kind) => {
        if (kind !== "navigate") bridge();
      },
      // target=_blank and window.open: the embedder decides, as for a link.
      newWindow: (url) => {
        if (bridged(current.sandbox)) events.link(url);
      },
      loaded: () => {
        bridge(HEED_BRIDGE);
        if (asked === generation) events.loaded();
      },
    },
  );
  const gecko = await starting;

  return {
    show(page) {
      current = page;
      const mine = ++generation;
      stopPoll();
      // (One that stopped has nothing to hush.)
      void gecko.evaluate(HUSH_BRIDGE).catch(() => "");
      void resolve(page).then(
        (resolved) => {
          if (disposed || mine !== generation) return;
          if ("refused" in resolved) {
            events.overlay(resolved.refused);
            return;
          }
          dbg("show", resolved.url.slice(0, 80));
          asked = mine;
          gecko.load({ url: resolved.url });
        },
        (error: unknown) => {
          if (!isDisposed() && mine === generation)
            events.overlay(`Error: ${error instanceof Error ? error.message : String(error)}`);
        },
      );
    },
    postMessage(message) {
      if (bridged(current.sandbox)) void gecko.evaluate(postScript(message));
    },
    park(value) {
      parked = value;
      gecko.park(value);
      if (value) stopPoll();
      else startPoll();
    },
    dispose() {
      disposed = true;
      stopPoll();
      return gecko.dispose();
    },
  };
}
