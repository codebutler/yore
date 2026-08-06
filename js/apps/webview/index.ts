// WebView — a window that renders HTML with Gecko (the Firefox engine) compiled
// to WebAssembly, via the gecko.js embedding API. Deliberately chromeless: no
// address bar, no tabs, no browser UI. Surf is pc's browser; this is the engine
// as a *widget*.
//
// Lifecycle only (the no-DOM gate): view.ts builds the toolkit chrome,
// webview-window.ts owns the canvas and the engine. Multi-instance — every
// launch opens its own window with its own engine, so `active()` is the
// frontmost one.

import { toolkitApp } from "../../gui-app.ts";
import { buildWebView } from "./view.ts";
import { createWebViewDriver, type WebViewDriver } from "./webview-window.ts";

/** Shown on launch so an empty window doesn't look broken. */
const WELCOME = `<!doctype html><meta charset="utf-8">
<style>
  html { background: #101010; color: #e8e8e8; font: 16px/1.5 system-ui, sans-serif; }
  body { margin: 0; display: grid; place-items: center; height: 100vh; }
  h1 { margin: 0 0 .25em; font-size: 28px; letter-spacing: .01em; }
  p { margin: 0; opacity: .7; font-size: 14px; }
</style>
<h1>Rendered by Gecko</h1>
<p>Firefox's engine, compiled to WebAssembly.</p>`;

interface WebViewInstance {
  loadHtml(html: string): Promise<void>;
  loadUrl(url: string): Promise<void>;
  dispose(): void;
}

export function create() {
  const app = toolkitApp<WebViewInstance>(
    { app: "webview", title: "WebView", width: 800, height: 600, minWidth: 320, minHeight: 240 },
    (chrome) => {
      const view = buildWebView(chrome);
      let driver: WebViewDriver | null = null;

      view.withHost((el) => {
        driver = createWebViewDriver(el, {
          onStatus: (msg) => view.setStatus(msg),
          onOverlay: (msg) => view.setOverlay(msg),
        });
        // The engine boots lazily on the first load, so this doubles as the
        // "bring it up" trigger for a freshly opened window. Swallow the
        // rejection: navigate() already reports failures in the statusbar and
        // on the surface, and nothing here can act on it.
        driver.loadHtml(WELCOME).catch(() => {});
      });

      return {
        root: view.root,
        loadHtml: (html: string) => driver?.loadHtml(html) ?? Promise.resolve(),
        loadUrl: (url: string) => driver?.loadUrl(url) ?? Promise.resolve(),
        dispose: () => driver?.dispose(),
      };
    },
    // Every window owns a whole Gecko instance (a ~237 MB wasm module, its
    // pthreads, a ResizeObserver), so closing ONE window has to tear that one
    // down — onQuit alone only ever visits windows still live at app shutdown.
    // dispose() is idempotent, so a window that is open at quit time is safe to
    // hit from both hooks.
    { onClose: (inst) => inst.dispose(), onQuit: (inst) => inst.dispose() },
  );

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost window ──
  function front(): WebViewInstance {
    const inst = app.active();
    if (!inst) {
      const err = new Error("no WebView window is open") as Error & { code: string };
      err.code = "APP_NOT_RUNNING";
      throw err;
    }
    return inst;
  }

  async function loadHtml({ html }: { html: string }): Promise<void> {
    let inst = app.active();
    if (!inst) {
      await app.show();
      inst = app.active();
    }
    await inst?.loadHtml(html);
  }

  async function open({ url }: { url: string }): Promise<void> {
    let inst = app.active();
    if (!inst) {
      await app.show();
      inst = app.active();
    }
    await inst?.loadUrl(url);
  }

  return { ...app, loadHtml, open, front };
}
