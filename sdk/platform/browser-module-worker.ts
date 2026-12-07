// Create a module Worker that loads under cross-origin isolation on GitHub Pages.
//
// Production cannot send COOP/COEP headers, so sw.js re-serves scripts with
// them. Chromium blocks a top-level module-worker script fetched through that
// reconstructed response, while a Blob worker can import it as a subresource.
// Firefox does the opposite: Blob workers bypass the page's service worker
// (so .ts imports are never transpiled), while a direct module Worker URL is
// intercepted by sw.js and loads normally.
// The shim is needed only on a service-worker-controlled non-Gecko browser page.

export function shouldUseBlobModuleWorkerShim(
  browser: Pick<Partial<Navigator>, "serviceWorker" | "userAgent"> = navigator,
): boolean {
  if (!browser.serviceWorker?.controller) return false;
  const ua = browser.userAgent ?? "";
  const isGecko = /\bGecko\//.test(ua) && !/\blike Gecko\b/i.test(ua);
  return !isGecko;
}

export function createBrowserModuleWorker(url: string | URL): Worker {
  if (!shouldUseBlobModuleWorkerShim(navigator)) return new Worker(url, { type: "module" });

  const boot = `import ${JSON.stringify(String(url))};`;
  const blobUrl = URL.createObjectURL(new Blob([boot], { type: "text/javascript" }));
  const worker = new Worker(blobUrl, { type: "module" });
  // The Blob URL is needed only until the worker script has been fetched.
  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 10000);
  return worker;
}
