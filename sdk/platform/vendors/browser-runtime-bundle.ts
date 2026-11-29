// Cache both successful and rejected browser loads, matching classic bundle
// execution's once-per-URL lifetime in this page realm.
const bundles = new Map<string, Promise<void>>();

export function loadBrowserRuntimeBundle(url: string): Promise<void> {
  const cached = bundles.get(url);
  if (cached) return cached;
  const loaded = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => {
      resolve();
    };
    script.onerror = () => {
      reject(new Error(`Failed to load runtime bundle: ${url}`));
    };
    document.head.appendChild(script);
  });
  bundles.set(url, loaded);
  return loaded;
}
