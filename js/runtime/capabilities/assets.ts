// pc-os/assets — allowlisted bundled-asset loader.
//
// A compartment has no host I/O (no `fetch`), and it must NOT gain arbitrary host
// fetch through a side channel (cf. the `file:`-backing escape closed in the vfs
// cap, escape-e2e #15). This host-realm cap fetches ONLY assets in a FIXED
// EXACT-MATCH allowlist — there is no free path and no prefix/traversal, so a
// compartment can never reach host source or arbitrary same-origin endpoints
// through it. It returns inert `string`/`Uint8Array` (no host object crosses).
//
// The allowlist is the curated set of bundled repo assets apps may read. Add an
// entry here (host-controlled) when an app needs a new bundled asset; an app can
// never widen it.
const ALLOWLIST: ReadonlySet<string> = new Set<string>([
  "movies/starwars", // Flick's bundled ASCIImation sample (Simon Jansen, asciimation.co.nz)
]);

function resolveAllowed(asset: string): string {
  if (!ALLOWLIST.has(asset)) throw new Error(`pc-os/assets: not allowlisted: ${asset}`);
  return asset;
}

/** Load an allowlisted bundled asset as text. Throws if the asset is not allowlisted. */
export async function loadText(asset: string): Promise<string> {
  const path = resolveAllowed(asset);
  const res = await globalThis.fetch(path);
  if (!res.ok) throw new Error(`pc-os/assets: ${path} → HTTP ${res.status}`);
  return res.text();
}

/** Load an allowlisted bundled asset as inert bytes. Throws if not allowlisted. */
export async function loadBytes(asset: string): Promise<Uint8Array> {
  const path = resolveAllowed(asset);
  const res = await globalThis.fetch(path);
  if (!res.ok) throw new Error(`pc-os/assets: ${path} → HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
