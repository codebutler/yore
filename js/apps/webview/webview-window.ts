// WebView DOM driver — thin host around js/gecko/'s createGeckoEngine.
// The view (view.ts) stays DOM-free and hands this module its one host element
// through `.hostEl()`. Listed in tsconfig.drivers.json.
//
// The standalone WebView app is transitional (#875 moves this into Surf + a
// toolkit widget and deletes the app). Keep this file until that lands.

import { createGeckoEngine, type GeckoEngine } from "../../gecko/index.ts";

export interface WebViewDriver {
  loadHtml(html: string): Promise<void>;
  loadUrl(url: string): Promise<void>;
  dispose(): void;
}

export interface WebViewDriverOpts {
  onStatus: (msg: string) => void;
  onOverlay: (msg: string | null) => void;
}

export function createWebViewDriver(
  hostEl: unknown,
  { onStatus, onOverlay }: WebViewDriverOpts,
): WebViewDriver {
  const host = hostEl as HTMLElement;

  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  host.appendChild(canvas);

  let engine: GeckoEngine | null = createGeckoEngine(canvas, { onStatus, onOverlay });
  let disposed = false;

  const ro = new ResizeObserver(() => {
    if (!engine || disposed) return;
    const { clientWidth: w, clientHeight: h } = host;
    if (w > 0 && h > 0) void engine.resize(w, h);
  });
  ro.observe(host);

  return {
    loadHtml: (html) =>
      engine?.load({ url: "data:text/html," + encodeURIComponent(html) }) ?? Promise.resolve(),
    loadUrl: (url) => engine?.load({ url }) ?? Promise.resolve(),
    dispose() {
      disposed = true;
      ro.disconnect();
      engine?.dispose();
      engine = null;
    },
  };
}
