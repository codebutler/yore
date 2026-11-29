declare const Bun: { file(path: URL): { arrayBuffer(): Promise<ArrayBuffer> } };
/** Checkout assets are the same files served by the browser host. */
export function nativeAudioAssets(repository: string) {
  const root = new URL(repository.endsWith("/") ? repository : repository + "/");
  return async (url: URL | RequestInfo, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
    if (signal?.aborted) throw signal.reason;
    const target = new URL(url instanceof Request ? url.url : String(url), root);
    if (target.protocol === "file:") {
      if (!target.href.startsWith(root.href)) throw new Error("Audio asset outside checkout");
      const bytes = new Uint8Array(await Bun.file(target).arrayBuffer());
      if (signal?.aborted) throw signal.reason;
      return bytes;
    }
    if (!["http:", "https:", "data:", "blob:"].includes(target.protocol))
      throw new Error("Unsupported audio asset protocol");
    const response = await fetch(url instanceof Request ? url : target, { signal });
    if (!response.ok) throw new Error(`Audio asset HTTP ${String(response.status)}`);
    return new Uint8Array(await response.arrayBuffer());
  };
}
