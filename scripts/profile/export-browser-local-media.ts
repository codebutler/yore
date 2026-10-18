// File-backed browser export of SW-local uploads. Call from a user gesture;
// this reads only the named local media cache after the picker opens.
import {
  exportLocalMediaTransfer,
  MAX_LOCAL_MEDIA_BYTES,
  type LocalMediaEntry,
} from "../../sdk/system/nostr/internal/local-media-transfer.ts";

interface SaveHandle {
  createWritable(): Promise<{
    write(data: Uint8Array): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

async function boundedBlob(response: Response, mime: string): Promise<Blob> {
  const advertised = response.headers.get("content-length");
  if (advertised && Number(advertised) > MAX_LOCAL_MEDIA_BYTES)
    throw new TypeError("Local media response is too large");
  const reader = response.body?.getReader();
  if (!reader) return new Blob([], { type: mime });
  const parts: ArrayBuffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_LOCAL_MEDIA_BYTES) throw new TypeError("Local media response is too large");
      parts.push(next.value.slice().buffer as ArrayBuffer);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new Blob(parts, { type: mime });
}

async function* localMedia(): AsyncGenerator<LocalMediaEntry> {
  if (typeof caches === "undefined" || typeof caches.keys !== "function")
    throw new Error("Cache Storage is unavailable");
  if (!(await caches.keys()).includes("yore-media-local-v1")) return;
  const cache = await caches.open("yore-media-local-v1");
  const requests = (await cache.keys()).sort((a, b) =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0,
  );
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response || !response.ok) throw new Error("Local media changed during export");
    const mime = response.headers.get("content-type") || "application/octet-stream";
    yield { url: request.url, mime, blob: await boundedBlob(response, mime) };
  }
}

export async function saveBrowserLocalMediaTransfer(): Promise<void> {
  const host = globalThis as typeof globalThis & {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<SaveHandle>;
  };
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot save a streamed local media transfer");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-local-media.ndjson",
    types: [{ description: "Yore local media", accept: { "application/x-ndjson": [".ndjson"] } }],
  });
  const writer = await handle.createWritable();
  try {
    for await (const bytes of exportLocalMediaTransfer(location.origin, localMedia()))
      await writer.write(bytes);
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Preserve the original export error.
    }
    throw error;
  }
}
