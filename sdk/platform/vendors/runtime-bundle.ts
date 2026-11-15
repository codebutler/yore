// Host capability for vendor runtimes distributed as classic script bundles.
// Callers name the bundle URL; the owning realm supplies its loader.

let host: ((url: string) => Promise<void>) | null = null;
export function bindRuntimeBundles(next: NonNullable<typeof host>): () => void {
  if (host) throw new Error("Runtime bundle host already bound");
  host = next;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (host === next) host = null;
  };
}

export function loadRuntimeBundle(url: string): Promise<void> {
  if (!host) return Promise.reject(new Error("unavailable: Runtime bundle host in this realm"));
  return host(url);
}
