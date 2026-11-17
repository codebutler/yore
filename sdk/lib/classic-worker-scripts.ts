/** Load ordered classic scripts into a worker's shared global scope. Browser
 * workers have importScripts; Bun workers need an equivalent global script
 * evaluation, since dynamic import gives each file a private module scope. */
export async function loadClassicWorkerScripts(urls: readonly string[]): Promise<void> {
  const scope = globalThis as typeof globalThis & { importScripts?: (...urls: string[]) => void };
  if (typeof scope.importScripts === "function") {
    scope.importScripts(...urls);
    return;
  }
  if (typeof (globalThis as { Bun?: unknown }).Bun === "undefined")
    throw new Error("Classic script loading requires a worker runtime");
  const nativeVm = "node:vm";
  const { runInThisContext } = (await import(nativeVm)) as {
    runInThisContext(this: void, code: string, options: { filename: string }): void;
  };
  for (const url of urls) {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`Failed to load classic script ${url}: ${String(response.status)}`);
    runInThisContext(await response.text(), { filename: url });
  }
}
