// Create a module Worker that loads under cross-origin isolation on GitHub Pages.
//
// Production cannot send COOP/COEP headers, so sw.js re-serves scripts with
// them. Chromium blocks a top-level module-worker script fetched through that
// reconstructed response, while a Blob worker can import it as a subresource.
// The shim is needed only on a service-worker-controlled browser page.

export function createBrowserModuleWorker(url: string | URL): Worker {
  const browser: Partial<Navigator> = navigator;
  if (!browser.serviceWorker?.controller) return new Worker(url, { type: "module" });

  const boot = `import ${JSON.stringify(String(url))};`;
  const blobUrl = URL.createObjectURL(new Blob([boot], { type: "text/javascript" }));
  const worker = new Worker(blobUrl, { type: "module" });
  // The Blob URL is needed only until the worker script has been fetched.
  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 10000);
  return worker;
}
