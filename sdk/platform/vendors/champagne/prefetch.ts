// Fills Champagne's root image cache for offline use: a worker runs the
// vendored launcher with prefetchOnly, which fetches every piece into the
// same origin-private directory a launch reads (the fork's
// docs/browser-display.md, "The root as pieces").

interface PrefetchProgress {
  readonly type: "progress";
  readonly done: number;
  readonly total: number;
}
interface PrefetchExit {
  readonly type: "exit";
  readonly status: number;
  readonly error?: string;
}
interface PrefetchLine {
  readonly type: "stderr";
  readonly text: string;
}

/** Fetches every piece of the image at `url` into `cache`. */
export function prefetchChampagneRoot(
  url: string,
  cache: string,
  progress: (done: number, total: number) => void,
): Promise<void> {
  const worker = new Worker(new URL("./prefetch-worker.ts", import.meta.url), { type: "module" });
  return new Promise<void>((resolve, reject) => {
    const lines: string[] = [];
    worker.onmessage = (event: MessageEvent<PrefetchProgress | PrefetchExit | PrefetchLine>) => {
      const message = event.data;
      if (message.type === "progress") progress(message.done, message.total);
      else if (message.type === "stderr") lines.push(message.text);
      else {
        worker.terminate();
        if (message.status === 0) resolve();
        else reject(new Error(message.error ?? (lines.at(-1) || "The download failed")));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "The download failed"));
    };
    worker.postMessage({ url, cache });
  });
}

// StorageManager and OPFS can be absent on restricted or non-browser hosts.
function storageManager(): Partial<StorageManager> | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.storage;
}

async function opfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  const storage = storageManager();
  return storage?.getDirectory ? storage.getDirectory() : null;
}

/** Whether a piece cache for any version of the image exists. */
export async function hasChampagneRootPieces(): Promise<boolean> {
  return (await champagneRootCaches()).length > 0;
}

/** The names of the image's piece caches (one per version). */
export async function champagneRootCaches(): Promise<string[]> {
  const root = await opfsRoot();
  if (!root) return [];
  const names: string[] = [];
  for await (const name of root.keys()) if (name.startsWith("champagne-root-")) names.push(name);
  return names;
}

/** Deletes the image's piece caches, except `keep`. */
export async function removeChampagneRootPieces(keep: string | null = null): Promise<void> {
  const root = await opfsRoot();
  if (!root) return;
  for (const name of await champagneRootCaches())
    if (name !== keep) await root.removeEntry(name, { recursive: true });
}
