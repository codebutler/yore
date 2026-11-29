/**
 * Bundled Emscripten builds target browser workers. Bun
 * workers can run their WASM, but omit the worker URL and importScripts probe
 * those builds use during environment detection. Keep this compatibility
 * inside the vendor worker, not in the desktop process or shared renderer.
 */
export async function prepareEmscriptenWorker(
  engineUrl: string,
  wasmName: string,
): Promise<Uint8Array | undefined> {
  if (typeof (globalThis as { Bun?: unknown }).Bun === "undefined") return undefined;
  const worker = self as unknown as {
    location?: { href: string };
    importScripts?: (...urls: string[]) => void;
  };
  if (!worker.location)
    Object.defineProperty(worker, "location", {
      configurable: true,
      value: { href: engineUrl },
    });
  if (typeof worker.importScripts !== "function")
    worker.importScripts = () => {
      throw new Error("This engine cannot load classic worker scripts in Bun");
    };
  const url = new URL(wasmName, engineUrl);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load ${wasmName}: ${String(response.status)}`);
  return new Uint8Array(await response.arrayBuffer());
}
