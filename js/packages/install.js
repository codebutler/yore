// Disc package installer. ensureDisc(pkgId) is the only seam apps call:
// it resolves the registry entry, and if the .iso isn't already in
// /Home/Library/Discs/ it runs the Setup wizard (fetch → verify → write →
// mount), otherwise it re-mounts instantly. The pure orchestration lives
// in installCore() with injected deps so it unit-tests headless; ensureDisc
// wires the real VFS / iso-mount / installer-app deps via dynamic import.

export class CancelError extends Error {
  /** @param {string} pkgId */
  constructor(pkgId) {
    super(`Install cancelled: ${pkgId}`);
    this.name = "CancelError";
    this.pkgId = pkgId;
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{ signal?: AbortSignal, onProgress?: (loaded:number, total:number)=>void }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function downloadStream(fetchImpl, url, { signal, onProgress } = {}) {
  const resp = await fetchImpl(url, { signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
