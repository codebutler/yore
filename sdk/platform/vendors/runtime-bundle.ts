// Cached browser realization for vendor runtimes distributed as classic
// script bundles. Callers name the bundle URL; native script elements never
// cross the platform boundary.

let host: ((url: string) => Promise<void>) | null = null;
export function bindRuntimeBundles(next: NonNullable<typeof host>): () => void {
  if (host) throw new Error("Runtime bundle host already bound");
  host = next;
  return () => {
    if (host === next) host = null;
  };
}
const bundles = new Map<string, Promise<void>>();

export function loadRuntimeBundle(url: string): Promise<void> {
  if (host) return host(url);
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
