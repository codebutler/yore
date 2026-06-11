// nix-cache-http.js — an HTTP-backed binary cache for the substituter (#74,
// docs/linux.md §3, Phase E/N2-proper). The substituter's cache is an injected
// `{ narInfo(hash), fetchNar(url) }` abstraction; the unit tests use an in-memory
// one. This is the REAL one: it fetches a path's `<hash>.narinfo` and its
// `nar/<filehash>.nar.xz` over HTTP from a cache base URL (a mirrored cache.nixos
// .org-style directory served same-origin — produced by scripts/linux-demo/
// nixcache/produce.mjs). Pure (just `fetch`); `fetch` is injectable for tests.

/**
 * @param {string} baseUrl the cache root (e.g. "/nix-cache/" or "https://…/")
 * @param {{ fetch?: typeof fetch }} [opts] inject a fetch impl for testing
 * @returns {{ narInfo(hash:string):Promise<string|null>, fetchNar(url:string):Promise<Uint8Array> }}
 */
export function httpBinaryCache(baseUrl, opts = {}) {
  const doFetch = opts.fetch || fetch;
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  return {
    async narInfo(hash) {
      const res = await doFetch(base + hash + ".narinfo");
      if (res.status === 404) return null; // not in this cache — let the caller decide
      if (!res.ok) throw new Error("narInfo " + hash + ": HTTP " + res.status);
      return await res.text();
    },
    async fetchNar(url) {
      // `url` is the narinfo's relative URL (e.g. "nar/<filehash>.nar.xz").
      const res = await doFetch(base + url);
      if (!res.ok) throw new Error("fetchNar " + url + ": HTTP " + res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
