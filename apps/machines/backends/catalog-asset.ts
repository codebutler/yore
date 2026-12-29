// Resolve bundled VM assets against the checkout/application root. A relative
// fetch works in a page but has no base URL in the native Bun host.
const ROOT = new URL("../../../", import.meta.url);

export function catalogAssetUrl(path: string): URL {
  if (!path || path.startsWith("/") || path.includes("\\") || /^[a-z][a-z\d+.-]*:/i.test(path))
    throw new Error(`Invalid bundled Machines asset: ${path}`);
  const url = new URL(path, ROOT);
  if (!url.href.startsWith(ROOT.href) || url.search || url.hash)
    throw new Error(`Machines asset is outside the application: ${path}`);
  return url;
}

export async function readCatalogAsset(path: string, signal?: AbortSignal): Promise<Uint8Array> {
  const url = catalogAssetUrl(path);
  const response = await fetch(url, signal ? { signal } : {});
  if (!response.ok) throw new Error(`Failed to load ${path}: ${String(response.status)}`);
  return new Uint8Array(await response.arrayBuffer());
}
