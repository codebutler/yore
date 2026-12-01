// The engine's readOnly HTTP path ignores persist (it names a writable overlay).
// Serve its Range requests from version-scoped, fixed-size immutable pieces.
const PIECE = 1024 * 1024;
const IMAGE_ROOT = "yore-debian-images";
// StorageManager and OPFS can be absent on restricted or non-browser hosts.
function storageManager(): Partial<StorageManager> | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.storage;
}
async function imageRoot(create: boolean) {
  const storage = storageManager();
  if (!storage?.getDirectory) return null;
  try {
    return await (await storage.getDirectory()).getDirectoryHandle(IMAGE_ROOT, { create });
  } catch (err) {
    if (
      err instanceof DOMException &&
      ["NotFoundError", "SecurityError", "NotAllowedError"].includes(err.name)
    )
      return null;
    throw err;
  }
}
export async function hasDebianImagePieces() {
  if (await imageRoot(false)) return true;
  return (
    typeof caches !== "undefined" &&
    (await caches.keys()).some((name) => name.startsWith("linux-debian-"))
  );
}
export async function removeDebianImagePieces() {
  if (await imageRoot(false))
    await (await navigator.storage.getDirectory()).removeEntry(IMAGE_ROOT, { recursive: true });
  if (typeof caches !== "undefined")
    for (const name of await caches.keys())
      if (name.startsWith("linux-debian-")) await caches.delete(name);
}
export async function openImageCache(url: string, size: number, name: string) {
  const root = await imageRoot(true);
  const dir = await root?.getDirectoryHandle(name, { create: true });
  const cache = dir ? null : await caches.open(name);
  const network = globalThis.fetch.bind(globalThis);
  const pending = new Map<number, Promise<ArrayBuffer>>();
  async function load(start: number) {
    const key = new URL(url);
    key.searchParams.set("yore-piece", String(start));
    const end = Math.min(size, start + PIECE) - 1;
    if (dir) {
      try {
        const file = await (await dir.getFileHandle(String(start))).getFile();
        if (file.size === end - start + 1) return await file.arrayBuffer();
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "NotFoundError")) throw err;
      }
    }
    const hit = await cache?.match(key.href);
    if (hit) return hit.arrayBuffer();
    const res = await network(url, { headers: { Range: `bytes=${String(start)}-${String(end)}` } });
    if (
      res.status !== 206 ||
      res.headers.get("content-range") !== `bytes ${String(start)}-${String(end)}/${String(size)}`
    )
      throw new Error("Invalid Debian image range response");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength !== end - start + 1) throw new Error("Incomplete Debian image piece");
    if (dir) {
      const output = await (
        await dir.getFileHandle(String(start), { create: true })
      ).createWritable();
      try {
        await output.write(bytes);
        await output.close();
      } catch (err) {
        await output.abort().catch(() => {});
        throw err;
      }
    } else await cache?.put(key.href, new Response(bytes));
    return bytes;
  }
  function piece(start: number) {
    let work = pending.get(start);
    if (!work) {
      work = load(start).finally(() => pending.delete(start));
      pending.set(start, work);
    }
    return work;
  }
  return {
    async prefetch(progress: (loaded: number, total: number) => void) {
      for (let offset = 0; offset < size; offset += PIECE) {
        await piece(offset);
        progress(Math.min(size, offset + PIECE), size);
      }
    },
    install() {
      globalThis.fetch = async (input, init) => {
        if (input !== url) return network(input, init);
        const range = new Headers(init?.headers).get("range");
        const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
        if (range && !match) return network(input, init);
        let offset = Number(match?.[1] ?? 0);
        const end = Math.min(size - 1, Number(match?.[2] || size - 1));
        const headers = new Headers({ "content-length": String(end - offset + 1) });
        if (match)
          headers.set("content-range", `bytes ${String(offset)}-${String(end)}/${String(size)}`);
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(out) {
              if (offset > end) {
                out.close();
                return;
              }
              const start = Math.floor(offset / PIECE) * PIECE;
              const bytes = new Uint8Array(await piece(start));
              const part = bytes.subarray(offset - start, end - start + 1);
              offset += part.length;
              out.enqueue(part);
            },
          }),
          { status: match ? 206 : 200, headers },
        );
      };
    },
  };
}
export async function deleteDebianChanges() {
  const { resetDataDisk } = await import("../../../../vendor/unkernel/dist/web.mjs");
  if (storageManager()?.getDirectory)
    await resetDataDisk({ name: "linux-debian", backend: "opfs" });
  // The SDK's IDB reset clears blocks and metadata but leaves the database.
  if (typeof indexedDB !== "undefined")
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("kwdisk:linux-debian-v1");
      request.onsuccess = () => {
        resolve();
      };
      request.onerror = () => {
        reject(request.error ?? new Error("Could not delete the Debian changes disk"));
      };
    });
}
